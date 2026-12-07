# Pogosh CDS MCP server

Gives an AI application the Pogosh clinical decision support tools over the Model Context Protocol:
condition profiles with coded labs (LOINC) and imaging (RadLex), specialist routing, escalation triggers,
a triage layer, clinical calculators with references, an emergency safety check and a note analyzer.

It runs on your machine over stdio and calls `https://api.pogosh.com` with your key. Nothing else is contacted.

> **Advisory only.** Everything it returns is decision support for a licensed clinician, who decides.
> It is not a diagnosis, not an order, not advice to patients, and Pogosh is not FDA-cleared software.
>
> **No PHI without a BAA.** With an evaluation key, send synthetic or de-identified text only. Remember that
> the AI application you connect this to also sees whatever you type into it.

## Run it

Needs Node 20 or later and a Pogosh API key (a sandbox key by email at https://pogosh.com/developers#sandbox covers the seven corpus and calculator tools; the two note tools need an evaluation key from https://pogosh.com/#access).

From this folder:

```bash
npm install
POGOSH_API_KEY=your-key node src/index.mjs
```

Claude Desktop, Claude Code, Cursor and other MCP clients take a config entry like this
(use the absolute path to `src/index.mjs`):

```json
{
  "mcpServers": {
    "pogosh-cds": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/src/index.mjs"],
      "env": { "POGOSH_API_KEY": "your-key" }
    }
  }
}
```

Once the package is on npm the entry becomes `"command": "npx", "args": ["-y", "pogosh-cds-mcp"]`.

## Tools

| Tool | What it does | Tier |
|---|---|---|
| `pogosh_lookup_condition` | A word or phrase to condition ids. Run it first. | every |
| `pogosh_get_condition` | One condition's profile: labs, imaging, routing, escalation, calculators to offer | every |
| `pogosh_evaluate_symptoms` | Symptoms to matched conditions with full profiles | every |
| `pogosh_search_triage` | Urgency tier, disposition and routing for rare, pediatric and specialty conditions (`model_enriched`) | every |
| `pogosh_list_calculators` | The calculator catalog, with a text filter | every |
| `pogosh_get_calculator` | A calculator's inputs, ranges, references and notes | every |
| `pogosh_run_calculator` | Run a calculator on values the user supplied | every |
| `pogosh_emergency_check` | Emergency safety check on a de-identified note | premium |
| `pogosh_analyze_note` | A de-identified note in, the whole picture out | premium |

Every tool is read-only. The server sends the model these rules as its instructions:

- Present results as suggestions from "Pogosh CDS - advisory", never as a diagnosis or an order.
- Do not send patient identifiers.
- Calculators are offered, never run automatically: run one only when the user asked for it and gave every value.
- An emergency result of `null` means "no defining emergency found in this text", not "safe".
- Show `verified_summary`, `unit_note`, `evidence`, `notice` and `assurance_note` unchanged.

## Environment

| Variable | Meaning |
|---|---|
| `POGOSH_API_KEY` | Required. Sent only to the Pogosh API as a bearer token. |
| `POGOSH_BASE_URL` | Optional. Default `https://api.pogosh.com`. |

## Test

```bash
node test/mcp.test.mjs                        # offline: tool list, key error, input validation
POGOSH_API_KEY=your-key node test/mcp.test.mjs  # also calls the live API with a fictional patient
```

Docs: https://pogosh.com/developers. Support: support@pogosh.com. License: see LICENSE (free to use for integrating with the API; use of
the API is governed by your agreement with GigHz LLC).
