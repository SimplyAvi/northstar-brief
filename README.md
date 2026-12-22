# Northstar Brief

Northstar Brief is a local-first Jarvis-style morning intelligence desk in active development.
The current desktop prototype combines a sample-backed dashboard with optional public-source ingestion and local SQLite-backed article history; the broader analysis and personal-integration system remains planned.

The project avoids Home Assistant and avoids Claude lock-in.
All required runtime building blocks should be open source, and paid APIs should be optional rather than required.

## Run locally

```bash
npm ci
npm run dev
```

The development server prints the local URL to open. The prototype requires no secrets or external services. Run `npm run lint` for the configured TypeScript static check and `npm test` for the automated test suite. `npm run test:slow` runs the journeys that take over five minutes, such as a Refresh whose model answer arrives after more than five minutes; CI runs them when the model client changes.

RSS refreshes use an allowlisted same-origin bridge in the local Vite server so feeds are never requested cross-origin by the browser. The bridge is available in both `npm run dev` and `npm run preview`; it requires no account, key, or paid proxy. Static hosting without that local endpoint retains the honest sample fallback.

## Why this name

`Jarvis` is heavily used across GitHub projects and is associated with an existing fictional assistant brand.
`Northstar Brief` is more distinctive and describes the product goal: a daily and on-demand guide to what matters.

## Product goals

- Show an always-available morning dashboard on desktop.
- Provide a `Refresh latest` button for early wakeups or on-demand updates.
- Run a scheduled morning briefing automatically.
- Optionally run lightweight hourly refreshes that only spend model tokens when something important changed.
- Save every article, source, topic, summary, briefing, and user query to a searchable history.
- Let the user ask questions against both latest news and historical briefings.
- Read the quick synopsis out loud.
- Read any selected card, section, or answer out loud.
- Support voice or text follow-up questions.
- Include onboarding so the user can choose interests, sources, market indicators, analysis depth, and update cadence.
- Support custom topics such as companies, tickers, industries, government policy, AI labs, sports, crypto, people, and countries.
- Keep model providers swappable through an OpenAI-compatible abstraction.
- Keep the target model cost under $5/month for normal personal use.

## Initial product surfaces

### Desktop dashboard

The desktop dashboard is the first surface.
It should include:

- Morning synopsis.
- Market pulse.
- Technology and AI pulse.
- World events.
- Calendar and email priority brief.
- Day plan.
- Analysis and watchlist.
- Refresh latest button.
- Search and ask box.
- Read aloud controls.
- History browser.

### Future iPhone app

A native iPhone app is a phase two product.
It should sync with the desktop account and support:

- Morning brief view.
- Push notifications.
- Lock screen widget or Live Activity for the top summary.
- Tap-to-listen audio briefing.
- Queue a query from the phone.
- Shared preferences, history, sources, watchlists, and read state.

### Future personal integrations

Personal data integrations should be permissioned and separated from public news intelligence.
Likely integrations:

- Calendar.
- Email.
- Slack or Discord.
- Social feeds where APIs allow access.
- Messages only where the platform permits secure access.

## Dashboard sections

### Morning synopsis

A short executive summary that says:

- What changed overnight.
- What matters today.
- What is noise.
- What to watch by noon.

### Markets

Market data should include:

- Futures.
- Major indices.
- Rates.
- Oil.
- Gold.
- Crypto.
- Volatility.
- Sector movement.
- Watchlist tickers.
- Earnings and filings.
- Top market-moving news.
- Analysis of why the moves matter.

### Government and policy analysis

Government and policy analysis should detect:

- New regulations.
- Proposed rules.
- Passed laws.
- Agency actions.
- Tariffs.
- Budget changes.
- Interest-rate policy.
- Geopolitical actions.

For each item, the system should produce:

- Affected industries.
- Affected public companies when possible.
- Historical analogs.
- Likely short-term impact.
- Medium-term questions.
- Indicators to monitor.

### Technology and AI

Technology coverage should include:

- AI model releases.
- AI infrastructure.
- Chips and data centers.
- Developer tools.
- Cybersecurity.
- GitHub trends.
- Startup and product launches.
- Research papers.

### World events

World events should include:

- Major international developments.
- US news.
- Geopolitics.
- Energy.
- Disasters and crises.
- Economic indicators.

### Calendar, email, and day plan

The personal day brief should include:

- Today’s meetings.
- Conflicts and preparation reminders.
- Important unread email.
- People waiting on a reply.
- Tasks implied by email or calendar events.
- Suggested focus blocks.
- A ranked plan for the day.

## Onboarding requirements

The first-run onboarding should ask the user to configure:

1. Interests.
2. Preferred sources.
3. Blocked or low-priority sources.
4. Companies and tickers to follow.
5. Market indicators to include.
6. Government and policy categories to monitor.
7. Analysis style.
8. Briefing length.
9. Voice preference.
10. Update cadence.
11. Calendar and email permissions.
12. Monthly model budget target.

The onboarding should produce a local profile that can be edited later.

## Open-source-first technical stack

The initial implementation should prefer these open-source building blocks:

- TypeScript.
- React.
- Vite or Next.js.
- Tailwind CSS.
- DaisyUI or shadcn/ui.
- Framer Motion or Motion One for animations.
- `sql.js` for browser-local SQLite, with durable snapshots in IndexedDB when available.
- The typed repository module for database access; evaluate an ORM if a later runtime needs one.
- Browser `DOMParser` behind the allowlisted local bridge for RSS ingestion.
- Playwright only for sources that explicitly permit browser automation.
- Whisper.cpp for optional local speech-to-text.
- Piper, Kokoro, or browser SpeechSynthesis for text-to-speech.
- OpenAI-compatible SDK layer for hosted model calls.
- Ollama-compatible local model support as an optional future fallback.

The product should not require Claude.
Claude can be supported later as an optional premium provider.

## Free-first data sources

### Core free sources

- RSS feeds from selected news, tech, finance, and government sources.
- GDELT for global event tracking and history.
- Hacker News API for technology signal.
- GitHub API or GitHub trending data for developer trends.
- SEC EDGAR feeds and APIs for filings.
- Federal Reserve and Treasury public data where relevant.
- arXiv feeds for AI and computer science research.

### Optional free-tier sources

- Finnhub free tier for market news and quotes.
- Alpha Vantage free tier for selected market and news sentiment calls.
- NewsData.io, Mediastack, Perigon, or NewsAPI only if their terms and pricing fit the intended use.

### Source rules

- Prefer RSS and public datasets before paid APIs.
- Store source links and timestamps for every item.
- Do not scrape sources whose terms prohibit it.
- Do not require a paid API for the core experience.
- Treat every source as a plug-in with its own permissions, quota, and cost.

## Model strategy

The model layer should support multiple providers through a common interface.
Initial targets:

- OpenAI-compatible API.
- Gemini Flash free or low-cost tier.
- OpenRouter free or low-cost models.
- Optional local model support through Ollama.
- Optional Claude support only as a premium provider.

Routine summarization should use cheap models.
More expensive models should only be used for explicit deep analysis or fallback.

## Token and cost strategy

The system should control token usage by design:

1. Fetch metadata and snippets first.
2. Deduplicate repeated stories.
3. Cluster articles by topic.
4. Summarize only representative items.
5. Cache all article summaries.
6. Generate section summaries from cached notes.
7. Generate the final briefing from compressed section summaries.
8. Run hourly refreshes only when article clusters materially changed.

Target model budget:

- Lean daily use: under $1/month if possible.
- Rich daily dashboard: under $5/month.
- Expensive premium analysis: opt-in only.

## Storage requirements

The local database should store:

- Sources.
- Raw fetched article metadata.
- Article content where legally permitted.
- Article snippets.
- Topic clusters.
- Entity extraction.
- Ticker extraction.
- Summary cache.
- Briefing runs.
- User queries.
- User preferences.
- Read or dismissed state.
- Source reliability notes.

History should be queryable by topic, source, date, company, ticker, industry, and briefing run.

## Read aloud requirements

The read aloud feature should support:

- Read quick brief.
- Read full brief.
- Read selected section.
- Read selected card.
- Stop, pause, resume, and skip.
- Voice selection where supported.
- Short voice answers to follow-up questions.

A browser-based TTS path is acceptable for the first prototype.
A local or hosted high-quality voice can be added later.

## Animation and UI direction

The UI should feel like a command center rather than a static news page.
Useful inspiration areas:

- Animated voice orb.
- Audio waveform.
- Smooth card transitions.
- Timeline of the morning.
- Market pulse indicators.
- High-density information cards.
- Dark cinematic theme.
- Keyboard-first search and command palette.

GitHub projects to inspect for UI inspiration:

- `mdjahid11978-design/ai-jarvis-system`.
- `cyber1443/jarvis-ai-orb-web-animation`.
- `alexanderqchen/orb-ui`.
- `deepgram/ui`.
- `chevgan/react-ai-voice-visualizer`.
- `amunozdev/voiceorbs`.
- `OrbitingBucket/voice-orb-visualizer`.

## Security and privacy requirements

- Never commit API keys or OAuth tokens.
- Store secrets in local environment or a secure vault.
- Make email, calendar, social, and message integrations opt-in.
- Separate public news data from private personal data.
- Show which sources were used for every answer.
- Allow deletion of local history.
- Allow export of local history.
- Avoid sending private calendar or email data to a model unless explicitly enabled.

## Accessibility requirements

- Keyboard navigation.
- Readable contrast.
- Reduced-motion mode.
- Captions or transcript for spoken briefings.
- Clear source links.
- Mobile-responsive layout.

## Initial milestones

### Milestone 1: Local dashboard prototype

- Create React desktop dashboard.
- Add static sample data.
- Build animated Jarvis-style shell.
- Add section cards and read-aloud controls using browser TTS.

### Milestone 2: Ingestion and storage

- Add SQLite database.
- Add RSS ingestion.
- Add GDELT ingestion.
- Add Hacker News ingestion.
- Add source and article tables.
- Add deduplication.

### Milestone 3: Summaries and analysis

- Add model provider abstraction.
- Add cheap summarization pass.
- Add topic clustering.
- Add section summaries.
- Add final morning briefing generation.
- Add cost tracking.

### Milestone 4: Refresh and history

- Add scheduled morning run.
- Add Refresh latest button.
- Add hourly lightweight refresh option.
- Add searchable history.
- Add question answering over saved briefings.

### Milestone 5: Personal brief

- Add calendar integration.
- Add email priority summary.
- Add day-plan generation.
- Add explicit permissions and privacy controls.

### Milestone 6: Mobile planning

- Define API for desktop and mobile sync.
- Design iPhone app surface.
- Design lock screen widget or Live Activity.
- Decide whether to build native SwiftUI or a companion web app first.

## Non-goals for the first version

- Home Assistant integration.
- Smart-home control.
- Always-listening microphone by default.
- Paid-only news provider dependency.
- Claude-only implementation.
- Unattended posting to social media. The Big picture page fills in an X post, copies a LinkedIn post, or queues an approved draft in the person's own Buffer account; the app posts nothing the person has not approved one draft at a time.
- iPhone app before the desktop dashboard and storage model are stable.

## Development requirements

- Use TypeScript for application code.
- Keep provider interfaces modular.
- Keep source adapters modular.
- Add tests for deduplication, source parsing, summary caching, and cost estimation.
- Add linting and formatting before the first real implementation PR.
- Document every required external account and whether it is free, optional, or paid.

## Current status

This repository contains a TypeScript, React, and Vite desktop MVP. It provides the responsive dark dashboard, local first-run preferences, sample-content personalization, watchlist and history views, browser SpeechSynthesis read-aloud controls, and a local SQLite article/source-status repository persisted in IndexedDB when available. Live article history retains the newest 500 records, canonical local samples remain available, and legacy localStorage database snapshots migrate automatically.

The Refresh latest action can use the free public Hacker News API and arXiv through the local RSS bridge when those sources are selected. Fetched articles are stored locally, searchable, and shown with their real source links. The app remains useful with no network or secrets: bundled samples have no external links, and failed live sources are explicitly marked as sample fallback in both the dashboard and Preferences. GDELT, other source adapters, accounts, calendar, and email are not connected yet.

### Big picture page

The **Big picture** page (rail item, `#/big-picture`) has one page per NetNewsWire folder at its own address (`#/big-picture/world`, `/business`, `/ai-and-tech`, `/government`, `/jobs`, `/startups`, `/manufacturing`, `/cybersecurity`), each showing only that folder's headlines and stories; the bare address is a chart of which topics name the same companies, government bodies, people, investors or hacking groups, with the shared names listed and, under each link, the stories on both sides that name them (a leading US, U.S. or The is ignored when matching names); each topic page lists every headline of its folder, up to the latest 100. It turns the headlines from 47 feeds into digests: the 35 NetNewsWire feeds (copied into `server/desk/subscriptions.opml`; X accounts come from a local RSSHub at `http://127.0.0.1:1200`, override with `RSSHUB_URL`), five manufacturing feeds, seven free cybersecurity feeds (Cybersecurity Dive, Krebs on Security, BleepingComputer, The Hacker News, The Record, SecurityWeek and CISA's advisories), and the Federal Register significant-documents feed in place of its all-documents feed. A local Node server polls them every 15 minutes into a SQLite file (`~/Library/Application Support/northstar-brief/desk.sqlite`, override with `NORTHSTAR_DATA_DIR`) and keeps 30 days.

At 6 AM, noon and 6 PM, and when you press **Refresh**, a local model through an OpenAI-compatible endpoint (default Ollama at `http://127.0.0.1:11434/v1`, model `qwen3.8:27b`; change both in Settings or with `DESK_MODEL_URL` and `DESK_MODEL`) writes up to four stories for each of eight segments (News, Business and markets, AI and tech, Government policy, Jobs and economy, Startups, Manufacturing and Cybersecurity): what happened, the players by kind (companies, government, people, investors, workers, the public and hackers), where the money goes, a gains, pays, mixed or neutral call with a reason for a common worker and for wealthy people and investors, pros and cons for each (labelled as analysis), what it means, and source links. A money flow is shown only when a cited headline states its dollar amount. Each segment waits up to 15 minutes for the model, which can be that slow while another program uses the same local model; a longer wait ends that segment with *Model did not answer within 15 minutes*. Tech, Finance and Manufacturing recaps show the top three stories of the day, and a seven-day recap on Fridays. From a story you can write your one-line take, pick a stance and get an X draft and a LinkedIn draft in your voice (samples in Settings), then **Open X filled in** or **Copy and open LinkedIn**. The app never posts for you: with a Buffer key saved in Settings (kept in the macOS Keychain), **Approve and schedule** queues that one draft through Buffer's GraphQL API for your X and LinkedIn channels at the next weekday slot (default 8:30 AM and 12:30 PM, set in Settings), warns from 8 of Buffer Free's 10 queued posts per channel, refuses a full channel, and **Refresh status** reads each post back from Buffer. Nothing is sent without that press. Publishing with your own X or LinkedIn keys, and automatic or timed-veto posting, are not built.

Open `http://127.0.0.1:4177/#/big-picture`. The site is built and started once after install (`npm run build`, then `npm run desk`; developers can also run it that way) and then keeps itself running. In **Settings** on that page, switch on *Site at login* and *Digests at 6 AM, noon and 6 PM* to install the two launch agents (logs go to `~/Library/Logs/northstar-brief`). With *Site at login* on, the site keeps itself current. Every 30 seconds it reads the project folder's commit; when the folder has moved, such as a merged change being pulled in, it runs `npm ci` if the lockfile changed, builds the page into `dist.next`, swaps it into `dist` once no Refresh is running and restarts on the new server code. A login after the folder moved builds first and shows an *updating* page until the page matches the server code. A failed install or build keeps the earlier page, says so at the top of Big picture and tries again every 15 minutes; details go to `site.log`. Copies started with `npm run desk` serve the folder as it is. The digest, model and feeds run locally and need no account or key. Publishing is optional: it needs a Buffer account and a Buffer API key, pasted in Settings and kept in the macOS Keychain. `BUFFER_API_URL` overrides Buffer's address (default `https://api.buffer.com`). The tests use saved real feeds and recorded real model output, so CI needs no Ollama; the browser test needs Chrome or a Playwright Chromium.
