@AGENTS.md

# Deploying negaresh (read before pushing)

- Live at https://negaresh.caravansanat.com (VPS, Coolify, the repo's Dockerfile, Node 22, port 3000). Render is retired.
- Every push to `main` deploys automatically (GitHub webhook → Coolify, 1–4 min, full Next.js rebuild). Pushes to other branches do not deploy.
- Before pushing to `main`: run `npm test` (and `npx tsc --noEmit -p .`); only finished code goes to `main`, work in progress stays on a branch.
- Push only when no content job is running: `GET /api/v1/health` must show `pendingJobs: 0` and `slots.active: 0`. A redeploy kills running jobs.
- About 5 minutes after a push, check `/api/v1/health`: `build.builtAt` (and `build.commit` when Coolify passes it) must be the new build.
- Standing approval from the owner (27 Dec 2026): pushing finished commits to `main` is approved by default — do not ask «کامیت X رو روی main بفرستم؟». Push yourself once `npm test` passes, `tsc` shows no new errors, and health shows `pendingJobs: 0` and `slots.active: 0` (if a job is running, wait for it to finish, then push). After the deploy, check `build.commit` and report the push to the owner in Persian.
- This approval covers code pushes only. Still ask first for anything irreversible or outside the code: permanent deletions, Search Console actions, bulk writes to store pages, and anything else that changes data outside this repo.
- Panel login uses `BETA_ACCESS_SECRET`; its cookie works only over https. Keep it that way.
- `SITE_URL` / `NEXT_PUBLIC_SITE_URL` are Negaresh's own address (NEXT_PUBLIC needs a rebuild to change). Products are read from `STORE_URL` (default https://caravansanat.com), never from `SITE_URL`.
- Storage: Redis 7 with persistence (`REDIS_URL`) for content results; `LLM_USAGE_DB=/data/usage.sqlite` on a persistent volume. Nightly backups (server 7 days, Google Drive 14 days).
- The `product-crawler` repository is out of scope here.

# Working with the owner

- Always reply in Persian. Never put secrets in chat or ask for keys: the Negaresh API key is read inside the browser (`/api/panel/connection` → `apiKey`) and never reaches the sandbox; the store's `X-Caravan-Key` stays server-side. The owner types every password and solves every captcha.
- Search Console actions, permanent deletions and bulk writes to store pages need the owner's explicit yes. Moving WordPress posts to the trash is reversible and was approved case by case. Don't scrape Google (WebSearch is fine).
- Don't create new spreadsheets unless the owner asks; add tabs to existing ones. Large data goes in through the Sheets connector or an .xlsx copied in as a tab (temporary file trashed afterwards).
- Docker on the VPS (owner, 30 Dec 2026: «ایمیج‌ها و داکرهای استفاده‌نشده رو خودکار پاک کن»): Coolify's own Docker Cleanup (Servers → localhost → Docker Cleanup, daily 00:00 UTC) now deletes all old application images too («Delete all old images»), besides stopped Coolify containers, unused images and the build cache; unused volumes and networks are kept. Run it by hand («Run Cleanup») after a day of many deploys or when the disk fills. Rollback to an older image is no longer possible — redeploy an older commit instead.
- Disk: 197 GB; on 30 Dec 2026 it hit 100 % (Redis stopped writing, Coolify down). `/srv/caravan-data` (≈108 GB: runs 56, shop_wm 28, cache 11, images 8) belongs to another project — don't delete it without the owner. The Yotta panel's Remote console (console.yottasrc.com → service 176229 → Remote console) works when Coolify is down.
- Screen topics before writing: what we would delete later, we don't write in the first place (cost). All LLM jobs use deepseek/deepseek-v4.1-flash-1214 through OpenRouter; when the key's credit runs out every job fails with «اعتبار قابل استفاده یا سقف هزینه کلید API کافی نیست».

# Content rules (all writers)

- Caravansanat is a marketplace (≈241k products, ≈48k categories, 47 active sellers), not a dealer, workshop or fleet. Never write «نمایندگی»/«نماینده رسمی» as a claim, «مجاز», «رسمی», «بهترین», «کارگاه ما», «ناوگان ما», «همان روز», «فوری», «اورجینال» (write «اصلی»); no price, discount or warranty promises.
- Magazine exceptions: «بهترین» only as the reader's question (heading/FAQ), never as a store claim; «مجاز/فوری» only in the technical sense, never next to selling words.
- Landing pages: «نمایندگی X در شهر Y» only as the reader's question, without the store's name in that sentence; «رسمی» and «تضمین» never. The verified seller badge is «نماینده برند X».

# What runs where (Dec 2026)

- Store: caravansanat.com (WooCommerce). Subdomains: `khadamat.caravansanat.com` (repair / services / rent, 146 URLs, sitemap in GSC) and `blog.caravansanat.com` («مجله کاروان صنعت», cs_mag, sitemap in GSC). The GSC domain property covers both.
- Magazine (`src/lib/content/mag.ts`, `/api/v1/blog/mag`): rows from `data/mag-articles.json.gz` (9,841, sheet «مقاله‌ها»); screened first (`mag:screen` in Redis: keep / reject / aside), then written and published by the daily schedule at 05:00 Tehran (`MAG_DAILY`, default 30). Author is the WP user `negaresh`; slug ≤6 words; meta `rank_math_*`, `cs_mag_faq` (array of {q,a}), `cs_mag_shop_cat`.
- Crawl text (`src/lib/content/crawl.ts`): nightly 02:00 Tehran from the crawl sheet (columns E, J, K, O, P) via the service account; `resetTries` re-queues held items.
- Category impressions sync to the store: weekly, Friday 03:00 Tehran (28 days).
- Service pages (`src/lib/content/services.ts`, `/api/v1/services/drafts`): repair / fabrication / rental, saved as drafts in the store's `services` REST base; `GET ?list=1` lists every page.
- Dealer / maker landings (`src/lib/content/landing.ts`, `/api/v1/landing`): `ks/v1/landing/{brand|maker}/{term_id}`; a page is indexed from 3 sellers. Ronix (15719) written and live 9 Dey 1405; `sitemap-dealers.xml` submitted the same day. Kaveh 15951 (1 seller), Morvarid 38090 (0) wait.
- Morning report scheduled task (09:13 Tehran) covers the magazine and crawl text. GSC crawl-stats comparison reminder on 5 Bahman.

- LLM routing (31 Dec 2026): calls go to the cheapest providers right now for OUR token mix — live endpoint prices × our average input/output, and what each provider really charged us (50+ calls a day) beats its price list; top 6, refreshed every 15 min (`GET /api/v1/llm/route`). The old `LLM_PROVIDER_ROUTES` was keyed on v4-flash-0731 and silently stopped applying after the move to 1214.
- Crawl text at scale: `POST /api/v1/products/crawl {all:true, concurrency}` writes every pending product at once; `{categories:true}` writes the crawl's categories (column J = store term ids). Product campaigns run up to 256 at once; the store is the bottleneck: two save lanes, dropping to one for 10 min when saves get 2× slower than the best seen. After the developer moved page warming to the background (31 Dec), a 20-product save takes ~6 s. On 1 Jan 2027 every findable crawl product (≈51k) and category (4,654) had text; the ≈6k left are products the store doesn't have.
- Redis: results are stored brotli-compressed («b1:» prefix, plain JSON still read) — 3.8 GB → 1.6 GB on 1 Jan 2027. Redis was being OOM-killed (224 restarts) when another project's Python processes filled the server's RAM.
- Magazine drafts: all 2,815 screened topics written as drafts (30 Dec); `mag:publishDaily` = 35 a day at 05:00. Khadamat: every sheet row, 43 rental pages (one per intent) and Tehran/Karaj city pages (2+ real searches) as drafts; `srv:daily` = 150 a day at 03:30.

# Sheets

- Actions: `1U1drx0OqEiMQkOYwlJKCvoUaIMvExvRHKzJp6ayILrk` (opportunities 1–9; tabs 7–9 also copied to the dealer sheet).
- Dealers, distributors and makers: `1VaAnysuMKZ3mQp-2Tl1woBxaA4M4sUOy9Q5yT6gYQrg` — «پایش صفحه‌ها» (weekly GSC numbers per landing), «نمایندگی برند», «تولیدکننده», «پخش», «نامزدها» (pages short of 3 sellers).
- Services: `1vQOCx3_P9ZdE7ZMJ2iJEmSUqt24vBJmzg8nOoxuSYeA` (incl. «اجاره — اقدام»).
- Informational: `1UJrV7LWrqm8h-aIZAsyJ_goxKB0lj_TZi1pO9qvb7ZE` — «غربال مجله» (screen verdict per magazine row).

# Decisions so far

- Rent / repair / services moved to the khadamat subdomain and the blog to the blog subdomain (Dey 1405); main header shows «مجله», «وبلاگ» hidden.
- Seller roles: dealer and maker pages start with brands that already have 3+ sellers; recruit the rest (tab «نامزدها»).
- Redis prune was offered and declined for now («نه همین اوکی فعلا»).
- Next: finish every khadamat page, then raise the magazine rate to finish the screened rows within three months.
