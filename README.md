# Smart Contract Chatbot

Run locally on Windows (PowerShell):

1. Create file structure as provided. Set environment variables:

```powershell
cd server
echo GEMINI_API_KEY=YOUR_KEY > .env
```

2. Install deps and run server:

```powershell
cd ../server
npm i
npm run dev
```

3. Install deps and run client:

```powershell
cd ../client
npm i
npm run dev
```

4. Open the app at http://localhost:5173

Notes:
- Upload PDF/DOCX/TXT or paste raw text
- The server performs:
  - Parsing via pdf-parse, mammoth (DOCX), and plain text
  - Gemini summary, clause analysis and chat answers
  - CSV keyword matching via `server/data/clauses.csv`


