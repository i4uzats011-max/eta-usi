# Local Multi-Sheet Packing List / Invoice Workflow

The local workflow reads each worksheet independently because supplier and Marka
formats vary. It maps bilingual headers to a canonical schema, validates extracted
rows with Pydantic, learns successful header layouts for reuse, then creates one
combined workbook with:

- `DETAILED PACKING LIST` — columns aligned to the supplied PL sample.
- `COMMERCIAL INVOICE` — columns aligned to the supplied invoice sample.
- `SHEET SUMMARY` — per-source-sheet Marka and quantity/weight/CBM/value totals.
- `REVIEW ITEMS` — rows or sheets that need a person to confirm the mapping.

From the project root, process the Rama workbook folder:

```powershell
npm run ml:clearance-local -- "C:\Users\USER\Desktop\rama"
```

The default output folder is `C:\Users\USER\Desktop\rama\Generated_PL_CI_PYTHON`;
existing generated files are not overwritten. A single workbook can be processed
with the same command by passing its `.xlsx` path. Add `--no-ai` to use only local
semantic matching and saved templates.

Sentence Transformers runs on CPU and downloads its multilingual model on first
use unless the model is already cached. Instructor first tries a running local
Ollama model (`OLLAMA_MODEL`, default `qwen2.5:7b`), then configured xAI, NVIDIA,
Gemini, or Groq APIs. Cloud credentials are read from process environment or the
project `.env`. API use only occurs when local header matching is uncertain.

The browser clearance workflow remains the production/Vercel path. It already
generates PDF tables with the same columns as the supplied `PL- USI113656.pdf`
and `IN- USI113656.pdf` examples.
