import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
// Workaround pdf-parse index.js debug run by importing the library file directly
const pdf = require('pdf-parse/lib/pdf-parse.js');
import mammoth from 'mammoth';
import Papa from 'papaparse';
import { GoogleGenerativeAI } from '@google/generative-ai';

const app = express();
const upload = multer({ dest: 'uploads/' });

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// In-memory session storage (per process). For production, replace with a store.
const sessionStore = new Map();

function getSessionId(req) {
  // Lightweight header-based session. In production, use secure cookies.
  const sid = req.headers['x-session-id'] || req.query.sessionId;
  return sid || 'anonymous';
}

function readCSVSync(filePath) {
  const csvText = fs.readFileSync(filePath, 'utf-8');
  const { data } = Papa.parse(csvText, { header: true, skipEmptyLines: true });
  return data;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLAUSE_CSV_PATH = path.join(__dirname, 'data', 'clauses.csv');
let clauseRows = [];
try {
  if (fs.existsSync(CLAUSE_CSV_PATH)) {
    clauseRows = readCSVSync(CLAUSE_CSV_PATH);
  }
} catch (e) {
  console.error('Failed to load CSV', e);
}

const ai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');
const MODEL_NAME = process.env.GEMINI_MODEL || 'gemini-1.5-pro';
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || 'gemini-1.5-flash';

function shouldFallbackForQuota(error) {
  const msg = String(error?.message || error || '').toLowerCase();
  return msg.includes('429') || msg.includes('quota') || msg.includes('rate');
}

async function generateTextWithFallback(parts, preferModel = MODEL_NAME) {
  try {
    const model = ai.getGenerativeModel({ model: preferModel });
    const res = await model.generateContent({ contents: parts });
    return { text: res.response.text(), modelUsed: preferModel };
  } catch (e) {
    if (shouldFallbackForQuota(e) && FALLBACK_MODEL && FALLBACK_MODEL !== preferModel) {
      try {
        const model = ai.getGenerativeModel({ model: FALLBACK_MODEL });
        const res = await model.generateContent({ contents: parts });
        return { text: `_(Auto-fallback to ${FALLBACK_MODEL} due to quota limits.)_\n\n` + res.response.text(), modelUsed: FALLBACK_MODEL };
      } catch (e2) {
        throw e2;
      }
    }
    throw e;
  }
}

async function summarizeWithAI(text) {
  try {
    const { text: out } = await generateTextWithFallback([
      { role: 'user', parts: [{ text: `Summarize the following contract in 5-6 bullet points in plain language. Use emojis for clarity.\n\n${text}` }] },
    ]);
    return out;
  } catch (e) {
    console.error('Gemini summarize error:', e?.response || e?.message || e)
    return 'Summary unavailable (AI error).';
  }
}

async function analyzeClausesWithAI(text, checklist) {
  try {
    const prompt = `Extract the following clauses if present and quote the exact text, then explain in plain language and rate risk (Low, Medium, High). Clauses: ${checklist.join(', ')}. Also list any missing clauses.`;
    const { text: out } = await generateTextWithFallback([
      { role: 'user', parts: [{ text: `${prompt}\n\nContract:\n${text}` }] },
    ]);
    return out;
  } catch (e) {
    console.error('Gemini analyze error:', e?.response || e?.message || e)
    return 'Analysis unavailable (AI error).';
  }
}

function naiveKeywordMatch(text, csvRows) {
  const lowerText = text.toLowerCase();
  const matches = [];
  for (const row of csvRows) {
    const keywords = (row.keywords || '').toLowerCase();
    if (!keywords) continue;
    const anyHit = keywords.split(/[,;]/).some((kw) => kw.trim() && lowerText.includes(kw.trim()));
    if (anyHit) {
      matches.push({
        category: row.category || 'Unknown',
        example: row.example || '',
        risks: row.risks || '',
        suggestions: row.suggestions || '',
      });
    }
  }
  return matches;
}

async function extractTextFromFile(filePath, mimeType) {
  if (mimeType === 'application/pdf') {
    const dataBuffer = fs.readFileSync(filePath);
    const { text } = await pdf(dataBuffer);
    return text;
  }
  if (
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    filePath.toLowerCase().endsWith('.docx')
  ) {
    const dataBuffer = fs.readFileSync(filePath);
    const result = await mammoth.extractRawText({ buffer: dataBuffer });
    return result.value || '';
  }
  // Fallback to plain text
  return fs.readFileSync(filePath, 'utf-8');
}

app.post('/api/ingest/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const sessionId = getSessionId(req);
    const text = await extractTextFromFile(req.file.path, req.file.mimetype);
    fs.unlink(req.file.path, () => {});
    sessionStore.set(sessionId, { text });
    const summary = await summarizeWithAI(text);
    const matches = naiveKeywordMatch(text, clauseRows);
    res.json({ sessionId, summary, matches });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to ingest file' });
  }
});

app.post('/api/ingest/text', async (req, res) => {
  try {
    const { text } = req.body || {};
    if (!text) return res.status(400).json({ error: 'Missing text' });
    const sessionId = getSessionId(req);
    sessionStore.set(sessionId, { text });
    const summary = await summarizeWithAI(text);
    const matches = naiveKeywordMatch(text, clauseRows);
    res.json({ sessionId, summary, matches });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to ingest text' });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const sessionId = getSessionId(req);
    const state = sessionStore.get(sessionId);
    if (!state?.text) return res.status(400).json({ error: 'No document ingested for this session' });
    const { message } = req.body || {};
    if (!message) return res.status(400).json({ error: 'Missing message' });

    const systemPrompt = `You are a Smart Contract Chatbot. Use the provided contract to answer. Always include quoted clause text when relevant and a plain-language explanation. Provide risk level and suggestions when appropriate. Use Markdown and emojis.`;
    try {
      const { text: reply } = await generateTextWithFallback([
        { role: 'user', parts: [{ text: `${systemPrompt}\n\nContract:\n${state.text}` }] },
        { role: 'user', parts: [{ text: `Question: ${message}` }] },
      ]);
      res.json({ reply });
    } catch (e) {
      console.error('Gemini chat error:', e?.response || e?.message || e)
      res.json({ reply: 'AI unavailable (chat error). Please set GEMINI_API_KEY and try again.' });
    }
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Chat failed' });
  }
});

app.get('/api/analyze', async (req, res) => {
  try {
    const sessionId = getSessionId(req);
    const state = sessionStore.get(sessionId);
    if (!state?.text) return res.status(400).json({ error: 'No document ingested for this session' });
    const checklist = [
      'Payment Terms',
      'Termination',
      'Liability',
      'Intellectual Property',
      'Confidentiality',
      'Dispute Resolution',
      'Governing Law',
      'Indemnity',
    ];
    const analysis = await analyzeClausesWithAI(state.text, checklist);
    const csvMatches = naiveKeywordMatch(state.text, clauseRows);
    res.json({ analysis, csvMatches });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Analysis failed' });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

const PORT = process.env.PORT || 5050;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});


