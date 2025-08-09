import React, { useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:5050'

type Message = { role: 'user' | 'bot'; text: string }

export default function App() {
  const [sessionId] = useState(() => {
    const existing = localStorage.getItem('sessionId')
    const sid = existing || crypto.randomUUID()
    if (!existing) localStorage.setItem('sessionId', sid)
    return sid
  })
  const [file, setFile] = useState<File | null>(null)
  const [rawText, setRawText] = useState('')
  const [loading, setLoading] = useState(false)
  const [summary, setSummary] = useState('')
  const [matches, setMatches] = useState<any[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [ingested, setIngested] = useState(false)
  const chatEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!file && !rawText.trim()) return
    setLoading(true)
    try {
      let data
      if (file) {
        const form = new FormData()
        form.append('file', file)
        const res = await fetch(`${API_BASE}/api/ingest/upload`, {
          method: 'POST',
          headers: { 'x-session-id': sessionId },
          body: form,
        })
        data = await res.json()
      } else {
        const res = await fetch(`${API_BASE}/api/ingest/text`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-session-id': sessionId,
          },
          body: JSON.stringify({ text: rawText }),
        })
        data = await res.json()
      }
      setSummary(data.summary || '')
      setMatches(data.matches || [])
      setIngested(true)
      setMessages([{ role: 'bot', text: 'Document ingested. Ask me anything about it.' }])
    } finally {
      setLoading(false)
    }
  }

  const sendMessage = async () => {
    const text = input.trim()
    if (!text) return
    setMessages((m) => [...m, { role: 'user', text }])
    setInput('')
    const res = await fetch(`${API_BASE}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-id': sessionId,
      },
      body: JSON.stringify({ message: text }),
    })
    if (!res.ok) {
      if (res.status === 400) {
        setIngested(false)
        setMessages((m) => [...m, { role: 'bot', text: 'No document ingested for this session. Please upload a file or paste text, then try again.' }])
      } else {
        setMessages((m) => [...m, { role: 'bot', text: `Chat failed (${res.status}).` }])
      }
      return
    }
    const data = await res.json()
    setMessages((m) => [...m, { role: 'bot', text: data.reply || 'No response' }])
  }

  const runFullAnalysis = async () => {
    if (!ingested) {
      setMessages((m) => [...m, { role: 'bot', text: 'Please upload a file or paste the contract text first.' }])
      return
    }
    setLoading(true)
    try {
      const res = await fetch(`${API_BASE}/api/analyze`, {
        headers: { 'x-session-id': sessionId },
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        const msg = err?.error || `Analysis failed (${res.status})`
        if (res.status === 400) {
          setIngested(false)
          setMessages((m) => [...m, { role: 'bot', text: 'No document ingested for this session. Please upload a file or paste text, then try Full Analysis again.' }])
        } else {
          setMessages((m) => [...m, { role: 'bot', text: msg }])
        }
        return
      }
      const data = await res.json()
      const sanitizeCell = (s: any) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
      const matchesToMarkdown = (rows: any[]) => {
        if (!rows?.length) return '### CSV Matches\nNo CSV matches found.'
        const header = '| Category | Example | Risks | Suggestions |\n|---|---|---|---|'
        const lines = rows.map((r) => `| ${sanitizeCell(r.category)} | ${sanitizeCell(r.example)} | ${sanitizeCell(r.risks)} | ${sanitizeCell(r.suggestions)} |`)
        return `### CSV Matches\n${header}\n${lines.join('\n')}`
      }
      setMessages((m) => [
        ...m,
        { role: 'bot', text: data.analysis || '' },
        { role: 'bot', text: matchesToMarkdown(data.csvMatches) },
      ])
    } finally {
      setLoading(false)
    }
  }

  const renderMarkdown = (md: string) => ({ __html: marked.parse(md) as string })

  return (
    <div className="container">
      <header>
        <h1>Smart Contract Chatbot</h1>
        <p>Upload a contract or paste text, then chat. Powered by Google Gemini.</p>
      </header>
      <section className="ingest">
        <form onSubmit={handleUpload} className="ingest-form">
          <div className="row">
            <input type="file" accept=".pdf,.docx,.txt" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            <button type="submit" disabled={loading}>Ingest File</button>
          </div>
          <div className="or">or</div>
          <textarea
            placeholder="Paste contract text here..."
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            rows={8}
          />
          <div className="row">
            <button type="submit" disabled={loading}>Ingest Text</button>
            <button type="button" onClick={runFullAnalysis} disabled={loading || !ingested}>Full Analysis</button>
          </div>
        </form>
        {summary && (
          <div className="summary">
            <h3>Summary</h3>
            <div dangerouslySetInnerHTML={renderMarkdown(summary)} />
          </div>
        )}
        {!!matches.length && (
          <div className="matches">
            <h3>CSV Matches</h3>
            <ul>
              {matches.map((m, i) => (
                <li key={i}>
                  <strong>{m.category}</strong>: {m.risks}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
      <section className="chat">
        <div className="messages">
          {messages.map((msg, idx) => (
            <div key={idx} className={`msg ${msg.role}`}>
              {msg.role === 'bot' ? (
                <div dangerouslySetInnerHTML={renderMarkdown(msg.text)} />
              ) : (
                <div>{msg.text}</div>
              )}
            </div>
          ))}
          <div ref={chatEndRef} />
        </div>
        <div className="input-row">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask a question about the contract..."
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendMessage()
              }
            }}
          />
          <button onClick={sendMessage}>Send</button>
        </div>
      </section>
    </div>
  )
}


