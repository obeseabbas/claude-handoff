# Examples

Everything here comes from synthetic sessions: no real transcript, project or person.

| File | What it is |
|---|---|
| `clean-export.txt` | `/handoff clean` text export of a synthetic five-subagent task |
| `sample-full.pdf`, `sample-full.html` | `/handoff all pdf` and `/handoff all html` of a synthetic weather-dashboard session |
| `sample-clean.pdf`, `sample-clean.html` | `/handoff clean all pdf` and `/handoff clean all html` of the same session |
| `sample-full.txt` | `/handoff all` (text) of the same session, for comparison |
| `generate.js` | Rebuilds the weather-dashboard samples (`node examples/generate.js`; needs Google Chrome or Chromium, or Edge with `HANDOFF_PDF_ALLOW_EDGE=1`) |

The weather-dashboard session has a pasted wireframe, a loading screenshot (intermediate, so clean mode leaves it out), an error screenshot, the final dashboard, a mobile screenshot from a subagent, an architecture diagram sent from the scratchpad folder, a chart the session generated, Japanese, Arabic and emoji text, and a test API key that is redacted.

## Checking that an AI really sees the images

Upload a sample PDF and ask questions whose answers appear **only in the images**, not in the text:

| Question | Answer (from the image) |
|---|---|
| In the error screenshot, what colour is the banner and what time is the cached data from? | Red; 06:00 |
| In the final dashboard, what humidity and wind speed are shown? | 41%; 12 km/h |
| Which bar in the 7-day forecast is a different colour, and what colour is it? | Thursday; orange |
| In the architecture diagram, what is the API Gateway's rate limit, and which box is dashed? | 60/min; Open-Meteo API (external provider) |
| In the July temperature chart, which city has the second-highest value? | Madrid (33) |
| What is written in the wireframe's top box? | HEADER — app name + logo |
| In the July temperature chart, what colour is the Cairo bar, compared with the others? | Red; the others are blue |

If the answers come back right, the images reached the model as pictures. Text alone cannot answer these questions.
