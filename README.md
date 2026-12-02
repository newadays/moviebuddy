# Movie Buddy

**Try it: [moviebuddy.pages.dev](https://moviebuddy.pages.dev/)**

Find the film you want across every streaming service you pay for, by typing
or saying it, even if you can't remember its name. Built on Muse Ember.

Say "the one where a guy relives the same day" and Movie Buddy names the
films you probably mean, checks each one is real, and shows which of your
services has it. See [Find a film](#find-a-film-type-or-say-it).

It also recommends: an agent that helps a group of friends agree on a film
across the streaming services they have between them.

One person sends a link. Everyone adds their mood, how long they have and their
services. The agent searches TMDB for films that fit the group, each person
votes in private, and the page shows where everyone agrees. One person alone is
a group of one, so there is a single path.

Before anyone asks, Muse Ember has already read every film the site can
recommend or ask you to rate, one call per film, and tagged how each one
feels to watch. Those tags drive both flows (see [The catalog](#the-catalog-muse-ember-tags-every-film-first)).

```
public/            the site (HTML, CSS, JavaScript, no build step); mic.js decides who sees the mic
src/worker.js      the API: the agent, groups, TMDB, limits, budget, trace
src/tags.js        how films are described: genres, moods and Ember's tags
src/catalog.js     Ember's tags for every film, written by the tagger
src/ember.js       Muse Ember's address, model and prices
scripts/           the catalog tagger, and exports of the trace and feedback
wrangler.jsonc     Cloudflare configuration
test/              tests and a local server that need no keys
```

## Find a film: type it or say it

A search box with a mic sits at the top of the home page. People describe the
film in their own words; they often don't know the title.

- **A title** ("Dune Part Two", "Heat 1995") is looked up on TMDB. If a film
  has exactly that title, it is shown at once. No Ember call, and no
  allowance is used.
- **Anything else** is one Muse Ember call (`POST /api/find`), at
  `reasoning_effort: "minimal"`. Ember answers in a strict schema with up to
  five films it thinks are meant ("time loop, Bill Murray") and what kind of
  film is wanted: genres, moods and tones from the catalog's lists, years,
  runtime, and a film it should be like.
- **Nothing invented is shown.** Every film Ember names is checked against
  TMDB's search (title, and year to within one). If fewer than two survive,
  "Films like that" are added: a TMDB search on your services with what was
  asked for, plus TMDB's recommendations for a film you named. They are
  ranked by how well their catalog tags match the moods and tones asked for.
  With kids watching, those are rated G or PG.
- **Where to watch** comes with every film: "On your Netflix" first, then
  other subscriptions, then rent or buy, with JustWatch's link.
- **Your services** are chosen once and kept on your device. Just me and Watch
  with friends start with them too.

**The mic** uses the browser's own speech-to-text, so Ember only ever sees
words. The words appear in the box as you speak, so a misheard one can be
fixed before pressing Find. It is offered only in **Chrome and Safari**:
other browsers (Firefox, Opera, Edge, Brave, Samsung Internet, other iOS
browsers) get no mic button, and typing works everywhere. Some of them expose
the same API and then fail when it is used, so `public/mic.js` checks both
the API and the browser; `test/mic.test.mjs` checks it against 15 browsers.
Chrome turns speech into text on Google's servers and Safari on Apple's; the
page says so under the box. Movie Buddy never receives audio.

**Cost.** A typed or spoken description is about 900 tokens in and a few
hundred out at minimal reasoning: about $0.0002. A title costs nothing. Each
visitor gets `FINDS_PER_DAY` (30) descriptions a day, everyone together
`DAILY_FIND_CAP` (800), and searches share the site's `BUDGET_USD` ceiling,
so the worst case is about $0.16 a day. Searches pass the same checks as a
round (same site, rate limit, allowance, daily cap, ceiling, human check).
What was searched and what came back is kept 30 days for the trace
(`find:<time>:<id>`), without the visitor's services or address;
`npm run trace` includes it.

## The catalog: Muse Ember tags every film first

Thousands of small Ember calls on real, messy data, at about a hundredth of
a cent each.

- **Which films:** every film the site can show. The 200 most-voted films in
  each genre, any era, and the 200 most voted rated G or PG (the films Just me
  asks you to rate); every film from the last five years with 50+ votes and a
  rating of 5.5+ (the films rounds recommend); and every film with 100+ votes
  from any era, 1915 on (the films "Find a film" can show under "Films like
  that"). 7,723 films on Nov 28; **25,788 on Dec 2**.
- **What Ember reads:** each film's title, year, genres, runtime, US
  certificate, overview, keywords and up to two excerpts of viewers' reviews
  from TMDB, spoilers, sarcasm and rants included.
- **What it writes,** in a strict JSON schema (`src/tags.js`): a 0-3 score for
  each of the site's four moods, two to four tones from a fixed list of 26
  ("tense", "bittersweet", "whimsical"…), pace, and intensity (how dark,
  violent or frightening). Every answer is checked in code; one that fails the
  check is kept out, not guessed at.
- **What it cost:** 25,789 calls, one with no answer and every other answer
  usable, **$3.17 in all, about $0.00012 a film** (19.8M tokens in, 65% of
  them billed at the cached rate; 4.84M out). The first 7,723 films cost
  $0.98 on Nov 28; the other 18,065 cost $2.19 on Dec 2, in about an hour. Calls ask for `reasoning_effort: "minimal"`: Meta's default is
  max, and a 20-film pilot at the default spent about 2,000 output tokens a
  film on a 40-token answer, eight times the cost.

How the site uses the tags:

- **Just me** learns which tones, moods and pace you like from the films you
  rate, beside their genres, keywords, director and cast. Every candidate is
  tagged before any detail is fetched, so how a film feels counts from the
  first cut. A pick's reason says what it shares with a film you liked:
  "Because you liked *Heat* · also tense and gritty".
- **Watch with friends** still draws films at random from the group's genres,
  but a film that suits everyone's mood fully is drawn about seven times as
  often as an untagged one, and one that suits nobody's about a twenty-fifth as
  often. A film that bridges two moods beats one that suits only one person.
  With kids watching, gentler films are preferred, on top of the G/PG rule.
- **Ember's own briefs** carry the tags, so its line on each film can say how
  it feels without inventing anything, and the search agent sees them in its
  results.
- **Every card** shows the film's tones ("Tense · twisty · dark"), and *Data
  for Nerds* shows how many films were tagged and what it cost.

Each group pick's mood fit (0-3) is kept in the evaluation log beside the
votes, so whether better-fitting films get more yes votes can be measured.

```
npm run tag -- --dry-run     # find the films and price the run: TMDB only, free
npm run tag -- --limit 20    # a pilot: read data/tags.jsonl before going on
npm run tag                  # the rest, up to the $3.60 cap
npm run deploy               # the Worker reads the new src/catalog.js
```

Keys come from `.dev.vars` or the environment. A run can be stopped and
started again; it skips films already tagged.

| File | What |
|---|---|
| `src/catalog.js` | the tags the Worker reads: a short code per TMDB id, no titles or TMDB text. Committed. |
| `data/tags.jsonl` | one line per film tagged, with its title |
| `data/tag-trace.jsonl` | every Ember call: prompt, reply, tokens and cost |
| `data/tag-failures.jsonl` | films whose answer was unusable (`--retry-failed` tries them again) |
| `data/films.json` | the films found (`--rediscover` searches again) |

`data/` is git-ignored, because the trace holds TMDB's text.

**Money.** The tagger has its own cap, `--max-usd` (default $3.60), for all
runs together, read from `data/tag-trace.jsonl`. Each call's worst case is set
aside before it starts, so calls running at the same time cannot pass the
cap, and a call that gets no answer is counted at its worst case, since Meta
may still have billed it. `BUDGET_USD` is lowered to $4.50 to make room: $4.50
for the site, $3.60 for tagging and $0.75 for the search accuracy test is
$8.85 at most, leaving $1.15 of the $10.

## Hackathon disclosure

Built for the Meta Muse Ember Hackathon (build window Nov 23 to Dec 2, 2026).

**All of it is new work from the build window.** The repository's first
commit is Nov 24 and its last is Dec 2; every change since is in the commit
history and the merged pull requests. Nothing here existed before the event.

**What was built during the event:**

- **Find a film:** type or say a film you can't name; Muse Ember names the
  likely films, each checked against TMDB, shown with where it streams.
  Includes the mic with its live signal trace and the "Is this the one?"
  answers.
- **Recommendations:** Just me (rate films you know, get three picks with
  reasons) and Watch with friends (a group answers, votes, and agrees on a
  film), with Ember choosing and explaining the picks.
- **The tagged catalog:** Ember tagged 25,788 films for mood, tone, pace and
  intensity, one call per film (`scripts/tag-catalog.mjs`).
- **The search accuracy test:** Ember describes 1,000 films without their
  titles and the real search tries to find them (`scripts/eval-find.mjs`).
- **Running it safely in public:** the spending ceiling, per-visitor and
  daily limits, the prompt/token trace, the evaluation log and *Data for
  Nerds*.

**Where Muse Ember is called:** tagging the catalog (one call per film),
each described search (one call), each recommendation round (one to a few
calls), and the accuracy test (two calls per film). Every call is logged with
its prompt, reply, tokens and cost; see [Proof of usage](#proof-of-usage).

**Usage:** Meta Usage page (Nov 23 – Dec 2): $0.00 billed; 20.9M input / 5.6M
output tokens across 27.9k requests. At list prices, Movie Buddy estimates
this at about $3.61.

**What it relies on that is not ours:** film data and posters from TMDB,
streaming availability from JustWatch (via TMDB), the browser's own speech
recognition for the mic, and Cloudflare Workers and Pages for hosting. No
film artwork is stored in this repository: posters are loaded from TMDB at
runtime under TMDB's terms, and sample mode uses invented titles with no
images. The code was written with the help of Claude Code, an AI coding
assistant; its commits say so.

## Try it with no keys

```
npm test         # 91 tests against stand-in services
npm run local    # the whole site on http://localhost:8790
```

Open the local site in two browser windows to try a group. Opening
`public/index.html` straight from disk also works: with no server it switches
to sample mode (solo only, three invented stand-in titles) and says so at the
top.

## Deploy

You need a Cloudflare account, a Meta Model API key and a TMDB "API Read
Access Token" (the long one, not the short v3 key).

```
npm install
npx wrangler login

# 1. Storage for groups and usage counters. Paste the id it prints into wrangler.jsonc.
npx wrangler kv namespace create USAGE

# 2. Keys. Each command prompts for the value; nothing is written to disk.
npx wrangler secret put MODEL_API_KEY
npx wrangler secret put TMDB_TOKEN
npx wrangler secret put VISITOR_SALT      # any long random string
npx wrangler secret put ADMIN_KEY         # another one; unlocks the trace export

# 3. Ship it.
npx wrangler deploy
```

Wrangler prints the site's address when it finishes.

### The moviebuddy.pages.dev address

The live site is at moviebuddy.pages.dev. That address is a small Cloudflare
Pages project, in `pages/`, that hands every request, unchanged, to this
Worker through a service binding. So there is one copy of the site, its keys,
its data and its spending limit, and the address bar keeps saying pages.dev.
The old address, moviebuddy.workhelio.com, sends visitors on to it (the
`MOVED_TO` and `MOVED_FROM` settings in `wrangler.jsonc`).

```
npm run deploy          # the Worker: the site itself. Do this first.
npm run deploy:pages    # the pages.dev front door. Only when pages/ changes.
```

Don't run `wrangler pages project create` in this repository: newer Wrangler
turns it into a Worker deploy that picks up `wrangler.jsonc` and takes over the
site's domain. The project already exists.

For local development with real keys, copy `.dev.vars.example` to `.dev.vars`,
fill it in, and run `npm run dev`.

## Turn on the human check (recommended before sharing the link)

1. In the Cloudflare dashboard, open Turnstile and add a widget for your site's
   address. You get a site key and a secret key.
2. `npx wrangler secret put TURNSTILE_SECRET` and paste the secret key.
3. Put the site key in `TURNSTILE_SITE_KEY` at the top of `public/app.js`.
4. `npx wrangler deploy`.

Do both steps 2 and 3 together. With only the secret set, every round is
refused; with only the site key set, the check is shown but not enforced.

## How a round works

There are two flows: **Just me**, which recommends from films you rate, and
**Watch with friends**, which works from everyone's mood and genres.

### Just me: rate films, then recommend (content-based filtering)

Four steps, then the results:

1. **Kids watching?** Asked first, so every later step respects it: with
   kids, Horror is not offered and the films to rate are rated G or PG.
2. **Genres:** pick 1 to 3.
3. **Rate films:** three well-known films from each genre (TMDB's most-voted,
   any era, from `GET /api/rate-films`). Each one is *Liked it*, *Not for me*
   or *Haven't seen it*. "Haven't seen it" swaps in another film, up to six
   times per genre. If nothing is liked, three more per genre are shown; after
   a second batch with nothing liked, the results are popular picks instead.
4. **Services**, then the results. Mood and time are not asked.

Each rated film is described by its TMDB attributes, with these weights:
genres 1, keywords 1.5, director 2, lead cast 1, decade 0.5; and by Ember's
tags from the catalog: each tone 1.5, each mood it clearly delivers 1, pace
0.5. A like adds those weights to a taste profile and a dislike takes them
away. Then:

- **Candidates:** films in the picked genres released in the **last five
  years**, on at least one of your services (US, included with the
  subscription), with the age-group rules below. Films you rated, swapped away
  or dismissed are never recommended.
- **Score:** the sum of the profile's weights over a candidate's attributes,
  divided by the square root of how many it has. The 32 most promising (shared
  out between the genres) get a closer look: keywords, credits, certificate
  and services.
- **Ember chooses:** the ten best matches go to Muse Ember with the films you
  liked and did not. It picks the three you are most likely to enjoy that
  differ from each other, and writes one line on each. No more than two may
  share a genre when you picked two or more. If Ember is down, the three best
  scores are shown.
- **Why it's here:** each card says "Because you liked *X*": the liked film
  that shares the most with it, and up to two tones they share ("· also tense
  and gritty").
- **Not for me** on a result swaps that one card for the next best match
  (`POST /api/party/:id/replace`). It is free: no round is used and Ember is
  not called. **Rate more films** adds three films per genre, then gives a new
  three (that uses a round).

**Sharing.** *Share my three* on the results makes a read-only link,
`/s/<id>` (`POST /api/party/:id/share`, free). It keeps only the sharer's
first name, their genres and the three films, for 30 days. Whoever opens it
sees the three with "Because *Segun* liked *X*" and a **Get your own three**
button that starts Just me with the same genres picked. The page carries
link-preview tags (title and the first film's backdrop), so it shows up as a
card in chat apps.

A round stays under Cloudflare's 50 outside requests: up to 6 searches, 32
film details and one Ember call.

### Watch with friends

The host first says whether kids are watching; guests are told the answer
(and, with kids, are not offered Horror). Then everyone answers four questions:
mood, genres (up to three, or skip), how long they have, and their streaming
services.

By default (`PICKER` is `"random"` in `wrangler.jsonc`):

1. The Worker takes the genres people picked, taking turns: a genre two or
   more people share comes first, then each person's first genre, then each
   person's second, and so on. Who goes first moves along each round, so the
   host does not always lead. If nobody picked any, it uses genres that suit
   the group's mood.
2. For each of three slots it draws one film **at random** from TMDB's 200 most
   popular matches in that genre released in the **last two years**, with at
   least 50 votes and a rating of 5.5 or more. So the same few hits do not come
   back every time. The draw is weighted by how well each film suits the
   group's moods, from Ember's tags (see [The catalog](#the-catalog-muse-ember-tags-every-film-first)).
3. Every rule is applied in code: the shortest time anyone has (90 minutes,
   about 2 hours or all evening; each film's real running time is checked),
   the age group, and the group's services. If a genre finds nothing, the draw
   loosens step by step: any service, then five years, then any genre.
   - **Kids watching:** only films rated exactly G or PG in the US, never
     horror. ("PG or lower" is not used: TMDB ranks unrated films below G.)
   - **Adults only:** no family films, unless someone picked the family genre.
4. One Ember call recommends the three films to the group: what each is, why
   it is worth watching, and whose genres or mood it fits. Ember cannot swap
   the films. If Ember is down, TMDB's own descriptions are shown.

Each card says whose genre it was drawn for ("Your thriller pick", "Segun's
drama pick", "A comedy pick for you and Segun").

Set `PICKER` to `"agent"` to use the search agent described below instead.

#### The search agent (`PICKER: "agent"`)

1. The host asks for a round. The Worker gathers every member's answers and
   what the group already voted on.
2. **The agent loop.** Ember is given two tools and decides what to do:
   - `search_films`: a TMDB search with genres, runtime, years and sort order
     that Ember chooses.
   - `get_film`: one title's runtime, description and services.
   It may make at most three tool calls. The Worker runs each call.
3. **The final answer.** Meta's API only supports `tool_choice: "auto"`, so the
   Worker ends the loop with a separate call that has no tools and a JSON
   schema. Ember returns three film ids, a reason for each, and who each suits.
4. The Worker keeps only films a tool actually returned, loads poster, runtime,
   trailer and where-to-watch from TMDB, and stores the round.

Searches cover films from the last five years, loosened before reaching back
up to ten.

## Tracing and checks

Every round is stored for 30 days with its trace: each tool call, its
arguments, how many films came back, tokens and time, and whether the fallback
ran. Each member's votes are stored beside it. Together they are the
evaluation log.

Eight instruction checks run in code on every round and are stored with it:
searched before answering, within the step limit, valid tool calls, no invented
films, three picks from Ember, reasons of 30 words or fewer, within the time
limit, within the token ceiling.

`npm run trace` exports them along with the prompts.

## Cost per round

Every round's cost is worked out from the token counts Meta reports, at Muse
Ember's list prices, and shown to the whole group under the cards and the
result. The usage screen shows the visitor's total for the day.

The prices are constants in `src/ember.js` (`PRICE_PER_MILLION`), shared with
the catalog tagger. It is an estimate, not a bill. Meta does report cached
tokens in `usage.prompt_tokens_details` (62% of the catalog run's input was
cached), and they are priced at the cached rate. Compare against Meta's
dashboard.

Rounds ask for `reasoning_effort: "low"`. Meta's default is "max", and
reasoning is billed as output; before this, rounds averaged about $0.0018.

## The waiting screen

While the agent works, a strip of TMDB's current popular films (US) drifts
past, and the first three appear on the home page with their details.
`GET /api/posters` asks TMDB's `/movie/popular` for the list and passes on
image links; the browser loads the pictures from TMDB. No artwork is stored in
this project. Until the list arrives, or if TMDB fails, the home page shows no
films rather than placeholders.

## Who is using it

The home page shows a count and a small card that cycles through recent
visitors: first name, city and country, and how long ago.

- Everyone is asked for a first name. A ticked box on that screen says the
  name and city will be shown on the home page; unticking it keeps them off.
- Kept: the first word of the name (letters only) and the city and country
  Cloudflare derives from the connection. No IP address, nothing about films.
- The newest 24 people are shown. `GET /api/wall` serves the list.
- There is no filter for rude names. To clear the list, delete the `wall` key:
  `npx wrangler kv key delete wall --binding USAGE --remote`

## The $10 budget

Going over $10 disqualifies an entry, usage during judging counts, and Meta's
spend alert only sends an email. So the Worker enforces its own ceiling:

- `BUDGET_USD` in `wrangler.jsonc` (now `4.50`) is the most the whole site
  may ever spend on Muse Ember. Before each round the Worker checks its running
  total, and once the ceiling is reached Ember is never called again.
- The catalog tagger and the search accuracy test run from your machine, not
  the site, so each has a cap of its own, for all its runs together: $3.60
  and $0.75. $4.50 + $3.60 + $0.75 = $8.85 at most, leaving $1.15.
- Money spent on rounds that fail is counted too.
- The usage screen shows the total spent and the ceiling to every visitor.

What the ceiling does not know: anything spent on the same Meta account
outside this site, such as Muse Code or tests with curl. Lower `BUDGET_USD` by
that amount. The total is an estimate at list prices and is kept in a store
with no atomic counter, so leave a margin; do not set it to 10.

## How good are the recommendations?

Every list of three films shown is kept, with the labels people give it, so
the recommendations can be measured with MRR, MAP@3 and NDCG@3.

- **Just me:** each result asks "How's this pick?" with *Would watch* (2),
  *Maybe* (1) and *Not for me* (0; it also swaps the film). Clicking
  "Watch on …" is noted too.
- **Groups:** each person's yes/no votes are the labels (1 / 0).

A film is relevant (for MRR and MAP) at *Would watch* or a yes vote; NDCG uses
every grade (gain 2^grade − 1). The formulas are in `src/metrics.js`.

What is stored, in KV, for a year, with no ids, names or places (people in a
group are P1, P2…):

| Key | What |
|---|---|
| `eval:<party>:<n>` | the three films in the order shown; for Just me, each film's place and score in the ranker's list, and its top 10 |
| `eval:<party>:<n>:fb` | Just me grades, swaps and watch clicks |
| `eval:<party>:<n>:v:P<i>` | one group member's votes |
| `stats` | running totals for the footer |

**Data for Nerds 🤓**, at the foot of every page, shows the running totals
from `GET /api/stats`: usage, how many films Ember tagged and what that cost,
and MRR / MAP@3 / NDCG@3 for Just me and for groups once each has five fully
rated lists. KV has no atomic counter, so the
footer is a live gauge. For exact figures:

```
ADMIN_KEY=... npm run feedback -- https://moviebuddy.workhelio.com
```

writes `feedback.jsonl` (one labelled list per line) and prints the metrics
recomputed from the raw labels, plus NDCG@3 for the ranker's own order of the
same films, to show whether the agent's reordering helps.

## How often does search find the film you mean?

Measured, not guessed: `npm run eval` (`scripts/eval-find.mjs`).

1. 1,000 films are drawn at random (seeded) from the catalog: 400 that people
   are asked to rate (well known), 300 from the last five years, and 300 older
   films with 100+ votes.
2. Muse Ember is shown each film's facts and writes what someone who has
   forgotten its title might type or say: one sentence, no words from the
   title, no names. Half typed, half spoken ("um, that movie where…"). The 4
   that still used a word from the title were set aside.
3. Each description goes through the site's real search: the Worker's own
   `/api/find`, run on a laptop against real TMDB and Muse Ember, with its own
   storage, so the live site's stats and visitor counts are untouched.

Results on Dec 2, 994 descriptions:

| Films | Found first | In the top 3 | Found at all |
|---|---|---|---|
| All | 31% | 32% | 34% |
| Well known (rated by many) | 53% | 55% | 58% |
| Last five years | 11% | 11% | 13% |
| Older, 100+ votes | 22% | 23% | 24% |
| Typed | 32% | 33% | 36% |
| Spoken | 30% | 31% | 32% |

What it shows:

- **When Ember names films, the right one is among them 64% of the time**
  (320 of 498). Half the time it names none, and the page then shows films
  like the description instead of a wrong guess. Nothing invented reaches the
  page: every name is checked against TMDB first.
- **Recent films are the weak spot.** Ember knows little about films from the
  last few years: 2020s films are found 16% of the time, against 48-58% for
  the 1990s and 2000s. The next step is a second path for those that does not
  depend on what the model remembers, such as matching the description
  against the overviews and keywords of recently released films.
- Spoken descriptions, with their "um"s and loose wording, do almost as well
  as typed ones.

The same model writes the descriptions and reads them, which may flatter
the result; every description, and where its film ranked, is in
`data/eval-results.jsonl`. Cost: 1,993 Ember calls (999 descriptions, 994
searches), **$0.39 in all, about $0.0004 a film tested**. The test has its
own cap, `--max-usd` (default $0.75), read from `data/eval-trace.jsonl`.

## Proof of usage

The submission needs a prompt/token trace and a Usage-page screenshot.

```
ADMIN_KEY=... npm run trace -- https://your-site.workers.dev
```

writes `trace.json`: every Ember call the site made, with the full prompt, the
reply, token counts and estimated cost, plus totals. Rounds are kept 30 days.
People appear in prompts only as P1, P2; there are no names in the trace.

If the catalog has been tagged, `trace.json` also has the tagger's totals
(`catalogTagging`), the search accuracy test's (`searchEvaluation`) and all
of them together (`combined`). Each tagging call, with its prompt and reply,
is in `data/tag-trace.jsonl`, and each test call in `data/eval-trace.jsonl`:
submit both files too.

For the screenshot, open Meta's Usage page, set Nov 23 to Dec 2 and filter to
Muse Ember.

## Limits

Set in `wrangler.jsonc` under `vars`:

| Setting | Default | Meaning |
|---|---|---|
| `ROUNDS_PER_DAY` | 10 | rounds each visitor may start per day |
| `EXTRA_ROUNDS` | 5 | granted once a day when a visitor asks |
| `DAILY_ROUND_CAP` | 400 | rounds for all visitors together per day |
| `FINDS_PER_DAY` | 30 | Find a film descriptions each visitor may search per day (titles are free) |
| `DAILY_FIND_CAP` | 800 | descriptions for all visitors together per day |

A group's round is charged to the host. Joining and voting are free. A group
holds at most 8 people and lasts two days.

A round request passes six checks before Ember is called: same-site origin,
the edge rate limit, the host's daily limit, the total daily cap, the dollar
ceiling, and the human check. A visitor's round is only counted when it
succeeds.

Visitors are counted by a hash of their IP address, so people behind one
address share an allowance.

## Before you rely on it

- The Worker has been tested against stand-ins, not the live TMDB, Meta or
  Cloudflare services. Run one real round after deploying and check the logs
  with `npx wrangler tail`.
- Groups are stored in Workers KV, which is eventually consistent and has no
  locking. Two friends joining in the same instant can overwrite each other;
  votes are stored per person and are safe. The free plan allows 1,000 writes
  a day, and a three-person round uses about seven. For heavier use, move
  groups to a Durable Object or D1.
- The page learns about changes by asking every four seconds. Friends see a
  new round within a few seconds, not instantly.
- A round with the agent is two to four Ember calls. Measure real tokens per
  round before trusting any cost estimate.
- The tags are Ember's judgement from TMDB's text, not facts. They rank and
  describe films; they never replace the certificate rule for kids.
- Films only, United States only. "All your services" means the services TMDB
  and JustWatch list for the US.
- Keep the TMDB and JustWatch credits in the footer; TMDB requires both.
