# Meta ads with AI for Aracuya and Abeiku: research

Researched 2026-12-06. Facts carry a source link; where a source is a vendor or a blog, or I could not read Meta's own page, it says so.

## Summary

- **Meta now ships its own AI tooling.** An official Ads MCP server (`https://mcp.facebook.com/ads`) and an Ads CLI let Claude create campaigns, ad sets, ads and creatives and read results. Both create everything paused. This replaces most third-party repos.
- **No App Review is needed for our own ad account.** Review, business verification and Tech Provider only come in when Abeiku manages other hotels' ad accounts.
- **"Hundreds of ads" at $5-10/day is half realistic.** AI can make hundreds of variants cheaply, but the budget can only judge about 4-6 new ads a week, and only on clicks, not bookings. Bookings will be too few to compare ads against each other.
- **Start by optimizing for landing page views, then checkout starts, then purchases.** At this budget an ad set will not reach the roughly 50 results a week that Meta's delivery system wants; that is normal and ads still run.
- **Split the work:** Muse makes the creative, a separate ads agent inside Abeiku runs the campaigns and the money. Paid third-party platforms are not worth it at this budget.
- **First step this week costs nothing:** put the Pixel and Conversions API on aracuya.com so bookings are counted before the first dollar is spent.

## 1. Landscape

**Meta's own AI**

- Advantage+ creative: Meta adjusts your images and text and can generate new images and video variations inside Ads Manager. Meta's own claim is +7% conversions for image generation ([Social Media Today](https://www.socialmediatoday.com/news/meta-shares-insight-into-the-performance-of-its-ai-based-ad-elements/734328/)). Free.
- Ads Creative Studio and generative video, announced at Advertising Week, 2026-10-06 ([Meta news](https://business.meta.com/news/); I read the headline only).
- Fully automatic ads "by end of 2026" was reported second-hand; media buyers said in April 2026 it is not ready ([Marketing Brew, 2026-04-07](https://www.marketingbrew.com/stories/2026/04/07/meta-ai-ad-creation)).
- Ads MCP server and Ads CLI for outside AI agents ([Meta blog, 2026-07-16, updated 2026-09-22](https://developers.facebook.com/blog/post/2026/07/16/meta-ads-mcp-server/)). See section 2.

**Third-party platforms** (prices from each vendor's pricing page, 2026-12-06)

| Tool | What it does | Cheapest plan | Fit at $5-10/day |
|---|---|---|---|
| [Madgicx](https://madgicx.com/pricing) | AI optimization, reports, ad management | $45/mo under $1K monthly spend, 7-day trial | No: costs 15-30% of our whole budget |
| [Bïrch (was Revealbot)](https://bir.ch/pricing) | Automated kill/scale rules, reports | $49/mo Essential, 14-day trial | No: Claude can apply the same rules |
| [AdCreative.ai](https://www.adcreative.ai/) | AI-made ad images and text | $39/mo Starter (pricing page was down; from the homepage) | No: Muse and Claude do this |
| [Pencil](https://trypencil.com/pricing) | AI ad creative, launch to Meta | $14/mo, 50 generations | Maybe later, for video only |
| [Smartly](https://www.smartly.io/) | Enterprise creative and media platform | No public price, demo only | No |
| [AdManage](https://admanage.ai/pricing) | Bulk ad launcher | $249.99/mo | No |
| [Ryze AI](https://www.get-ryze.ai/pricing) | "AI marketer" with its own MCP | $89/mo, 7-day trial | No |
| [Pipeboard](https://pipeboard.co/pricing) | Hosted Meta Ads MCP | Free: 2 accounts, 30 AI runs a week. Pro $29.90/mo | Backup option only |

Every paid tool costs more per month than a week or more of our ad spend. They pay off at thousands of dollars a month, not at $150-300.

## 2. Repos and MCP servers usable from Claude

GitHub numbers read with the GitHub API on 2026-12-06.

| Name | Stars | Last commit | Can do | Auth | Notes |
|---|---|---|---|---|---|
| **Meta Ads MCP server** (official, hosted, [docs](https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-mcp-server/ads-mcp-server-overview)) | n/a | docs updated 2026 | Create campaigns, ad sets, ads, creatives; insights; audiences; A/B tests; Ad Library search | Facebook login, user token, or Employee-role system user token; permission `ads_mcp_management` plus `ads_management` | Creates everything paused and asks before activating. Creative tool is "limited availability"; no separate media upload tool. Rolling out gradually |
| **Meta Ads CLI** (official, `pip install meta-ads`, [docs](https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-cli/ads-cli-overview.md)) | n/a | 2026 | Same create/update/delete, insights, pixels; uploads a local image or video with `--image` / `--video` | System user token, app id and secret in `.env` | Creates paused by default. Best for an agent on this box |
| [pipeboard-co/meta-ads-mcp](https://github.com/pipeboard-co/meta-ads-mcp) | 1,403 | 2026-12-01 | 130+ tools incl. image upload, dynamic creative, insights | Pipeboard account token (hosted) or own Meta app (local) | Maintained. Custom license, not standard open source; pushes its paid service |
| [gomarble-ai/facebook-ads-mcp-server](https://github.com/gomarble-ai/facebook-ads-mcp-server) | 370 | 2026-08-05 | Read insights only | Meta user token | MIT. Reporting only |
| [mikusnuz/meta-ads-mcp](https://github.com/mikusnuz/meta-ads-mcp) | 96 | 2026-10-19 | 135 tools, full management | Own token | MIT. Small project |
| [EfrainTorres/armavita-meta-ads-mcp](https://github.com/EfrainTorres/armavita-meta-ads-mcp) | 79 | 2026-12-03 | 125 tools, media upload from a set folder | Own token | AGPL. Active, small |
| [irinabuht12-oss/google-ads-meta-ads-mcp](https://github.com/irinabuht12-oss/google-ads-meta-ads-mcp) | 8,971 | 2026-10-27 | Points to Ryze's hosted MCP | Ryze account | 21 commits, one contributor: a front door for the $89/mo service, not code we would run |
| [facebook-python-business-sdk](https://github.com/facebook/facebook-python-business-sdk) / [nodejs](https://github.com/facebook/facebook-nodejs-business-sdk) | 1,629 / 627 | 2026-11-21 / 2026-11-19 | Everything in the Marketing API | Any token | Official SDKs, for product code |

**Recommendation:** the official **Meta Ads CLI** for the agent on this box (runs without a browser, uploads our own images and video, paused by default), with the official MCP server as the chat-style way in. For the Abeiku product itself, call the Marketing API directly from the Next.js app. No third-party repo is needed.

## 3. What Meta requires

**Accounts.** A Facebook Page and Instagram account for Aracuya, an ad account with a payment card, all inside one business portfolio, and a system user in that portfolio with the ad account and Page assigned.

**Permissions.** "If your app is only managing your ad account, standard access to the `ads_read` and `ads_management` permissions are sufficient", and standard access is approved automatically ([Meta authorization doc](https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization)). So **no App Review for Aracuya's own account**. The app starts on the "Limited" Marketing API tier, which Meta calls heavily rate-limited and meant for development; one small account should fit, but that is untested. "Full" needs 500 API calls in 15 days, under 15% errors, and App Review ([Meta blog, 2026-05-04](https://developers.meta.com/blog/updates-to-ads-management-standard-access-feature/)).

**Our app 1416351276566026.** Ads would mean adding a second use case to it while the WhatsApp review (submitted 2026-11-17) is pending. Meta's use-case page says nothing about that, so the effect is unknown. Safer: a second small app in the Automaddie portfolio just for ads. Also, `docs/whatsapp-setup.md` records that Harrison's Facebook account was restricted over two-factor login; if that has not cleared, it blocks creating the ad account and system user too.

**Counting bookings (Pixel + Conversions API).** The token is generated in Events Manager with "no need to go through App Review" ([Meta](https://developers.facebook.com/docs/marketing-api/conversions-api/get-started)). On aracuya.com:

| Step on the site | Event | Where |
|---|---|---|
| Any page | PageView | Pixel in the layout |
| Rooms pages | ViewContent | Pixel |
| Guest submits the booking form and is sent to Stripe | InitiateCheckout | Pixel, in `BookingCheckout.tsx` |
| Payment confirmed | **Purchase** with value and currency | Server, in `finalizeStripeSession` (the Stripe webhook and the confirmed page both call it); same for the MoMo path |

The Purchase must be sent from the server, because the guest pays on Stripe's page and may never return to ours. Use the Stripe session id as the event id on both the server event and the Pixel event on `/reserve/confirmed`, so Meta counts it once (48-hour window, [Meta](https://developers.facebook.com/docs/marketing-api/conversions-api/deduplicate-pixel-and-server-events)). Save the `_fbp` and `_fbc` cookies with the booking so the server event can be matched to the ad click (my design, not from Meta's page). Meta's standard events have no hotel fields such as check-in date ([Pixel reference](https://developers.facebook.com/docs/meta-pixel/reference)).

**Learning phase.** An ad set leaves "learning" after about 50 of its optimization events in 7 days, and edits (budget change over 20%, new ad, new targeting) restart it ([Lebesgue, 2026-09-21](https://lebesgue.io/blog/facebook-ads-learning-phase/), a third party quoting Meta; Meta's help page would not load). At $35-70 a week we will get a handful of bookings at best, so a purchase-optimized ad set will sit in "learning limited". That is a forecast, not a penalty; ads still run. Rather than start there:

1. Weeks 1-2: optimize for **landing page views**. Cheap, hundreds a week, enough to compare ads.
2. Weeks 3-4: optimize for **InitiateCheckout** (or WhatsApp conversations: click-to-WhatsApp ads need the WhatsApp number linked to the Page, [Meta](https://developers.facebook.com/docs/marketing-api/ad-creative/messaging-ads/click-to-whatsapp)).
3. After that: **Purchase**, once the Pixel has recorded real bookings.

## 4. "Hundreds of ads" at $5-10/day

Making hundreds is easy. Testing hundreds is not. An ad needs roughly 1,000 impressions or $3 before its click rate means anything (my rule of thumb), so $7 a day can judge about 4-6 new ads a week, on clicks. A month gives verdicts on 20-25 ads.

Two ways to get more variants per dollar:

- **Variants inside one ad.** A flexible ad holds up to 10 images or videos and 5 texts of each type, and Meta mixes them. The catch: there is no reliable per-image result, and by API it is reported to work only for Sales campaigns ([AdManage, updated 2026-12-04](https://admanage.ai/blog/meta-flexible-ads), a vendor). Good for running winners, poor for learning what won.
- **Many ad sets.** Each ad set needs its own budget and its own learning. At $10 a day, more than one ad set starves all of them.

So: **one campaign, one ad set, broad audience, 4-6 single-idea ads live at a time.** Test ideas (villa tour, stilt village, price, couples, families), not 100 wordings of one idea.

| Week | Budget | Optimize for | What runs |
|---|---|---|---|
| 1 | $5/day | Landing page views | 6 ads, one idea each |
| 2 | $7/day | Landing page views | Best 2 stay, 4 new ideas |
| 3 | $10/day | InitiateCheckout | Best 3-4 so far, 2 new variations of the leader |
| 4 | $10/day | InitiateCheckout, or Purchase if bookings are being recorded | Winners combined in one flexible ad, plus 2 new ads |

Rules the AI applies, once a day:

- No verdict before 1,000 impressions or $3 spent on that ad.
- Kill an ad whose cost per landing page view is more than twice the ad set's middle value, or whose click rate is under half of it.
- Never edit a live ad; pause it and add a new one. At most 2 new ads at once.
- Raise the budget by no more than 20% at a time, and only when cost per booking is under about 15% of the booking's value (what partners are already paid in commission).
- Hard stops: daily budget cap, an account spending limit set in Meta, and pause everything if a day's spend passes 125% of budget (Meta may spend up to 25% over on a good day, [Meta](https://developers.facebook.com/docs/marketing-api/bidding/overview/budgets)).
- New creative and any budget increase go to Harrison for a yes first.

## 5. Muse or a separate agent

| Option | For | Against |
|---|---|---|
| **A. Muse makes creative, an ads agent in Abeiku runs campaigns** (recommended) | Muse already owns content, the guest clips and his approvals. Spending logic lives in Abeiku code, where it becomes the hotel feature. Money sits with one narrow agent | Needs a handoff: Muse delivers files plus captions, the ads agent sends back a weekly "what won" note |
| B. Muse does everything | One agent | We cannot read Muse's files, so nothing it learns becomes an Abeiku feature; content and ad spend get mixed |
| C. Ads agent does everything | Simple | Duplicates Muse; two agents making Aracuya content in two styles |

## 6. Abeiku "ads" feature

**What a hotel sees:** connect Facebook (pick Page and ad account); set a daily budget and a monthly cap; a tray of AI-made ads from its own photos to approve; a results page showing spend, clicks, bookings and cost per booking; a pause button.

**MVP (Aracuya only, about 1-2 weeks of worker time, rough):** no connect screen, our own token in server settings; a daily job that pulls results and applies the rules in section 4; one dashboard page with results, ad approvals and budget. Abeiku already receives every paid Aracuya booking, so "results as bookings" is a join.

**Later (another 2-4 weeks, plus Meta's review time):** the connect screen, per-hotel budgets and billing, creative generation inside the app, click-to-WhatsApp ads.

**Multi-hotel needs Meta approval.** To manage other businesses' ad accounts: advanced access to `ads_management` through App Review, business verification, the Full API tier, and Meta says to "become a Tech Provider if this app will be for clients or other business portfolios" ([Meta use-case page](https://developers.facebook.com/documentation/development/create-an-app/marketing-api-use-cases)). The WhatsApp Tech Provider work in progress is the same kind of status. A possible shortcut, not verified: a hotel shares its ad account with the Automaddie portfolio as a partner, so it counts as an account we manage.

## 7. First step this week

Put the Pixel and Conversions API on aracuya.com (about a day of work, no ad spend), and set up the ad account so week 1 can start as soon as payments are ready. Needed from Harrison:

1. **Ad account:** confirm the Aracuya Page and an ad account sit in the Automaddie portfolio, add a card, and set an account spending limit of $300.
2. **Money:** $150-300 for the first four weeks.
3. **Yes to a site change:** the tracking code on aracuya.com.
4. **App choice:** a new small app for ads (recommended) or add ads to the existing app while its WhatsApp review is pending.
5. **Who to show ads to:** people in Ghana (Accra, Kumasi, Takoradi), who mostly pay by MoMo, or visitors and diaspora abroad, who pay by card. This decides whether ads wait for Paystack.
6. **Creative:** a yes for Muse to turn the banked guest clips into the first 6 ads.

## Not verified

- Meta's help pages on the learning phase and minimum budgets would not load; those numbers come from third parties.
- Ad prices in Ghana (cost per 1,000 views, per click, per booking) are unknown until the first week runs; the "4-6 ads a week" figure depends on them.
- Whether the official MCP creative tool is switched on for our account ("limited availability").
- Whether the Limited API tier is enough for daily use on one account.
