# Repo import eval: results

Written by `pnpm eval:repo-import -- --write` on 2026-12-11. Every number below is the script's output, unedited.

```
PROVISIONAL: 24 of 24 cases have labels nobody has reviewed yet.

Cases: 24. Labeled parts: 78.
Parts named correctly: 57/78 (73.1%)
Precision (picks that match the label): 57/61 (93.4%)
Recall (labeled parts picked correctly): 57/78 (73.1%)
Wrong picks: 4. Labeled parts it asked about instead of picking: 7.

Per part:
part        precision           recall
framework   23/23 (100.0%)      23/24 (95.8%)
hosting     4/6 (66.7%)         4/16 (25.0%)
database    7/7 (100.0%)        7/11 (63.6%)
login       8/9 (88.9%)         8/8 (100.0%)
files       n/a                 0/1 (0.0%)
payments    7/8 (87.5%)         7/7 (100.0%)
ai          1/1 (100.0%)        1/2 (50.0%)
email       3/3 (100.0%)        3/3 (100.0%)
analytics   n/a                 0/1 (0.0%)
monitoring  3/3 (100.0%)        3/4 (75.0%)
mobile      1/1 (100.0%)        1/1 (100.0%)

Every miss and wrong pick:
  vercel-nextjs-subscription-payments hosting: label vercel, picked (none)
  vercel-ai-chatbot database: label neon, picked (none)
  shadcn-taxonomy hosting: label vercel, picked (asked)
  shadcn-taxonomy database: label planetscale, picked (none)
  mickasmt-next-saas-stripe-starter hosting: label vercel, picked (none)
  ixartz-saas-boilerplate database: label neon, picked (none)
  nextjs-saas-starter hosting: label vercel, picked (none)
  timlrx-tailwind-nextjs-starter-blog hosting: label vercel, picked github-pages
  timlrx-tailwind-nextjs-starter-blog analytics: label umami, picked (none)
  full-stack-fastapi-template framework: label fastapi, picked (asked)
  clerk-nextjs-demo-app-router hosting: label vercel, picked (none)
  supabase-nextjs-openai-doc-search hosting: label vercel, picked (none)
  supabase-nextjs-openai-doc-search login: label (none), picked supabase-auth
  openai-realtime-console ai: label openai, picked (asked)
  precedent hosting: label vercel, picked (asked)
  once-campfire database: label sqlite-file, picked (none)
  once-campfire monitoring: label sentry, picked (none)
  resend-nextjs-app-router-example hosting: label vercel, picked (none)
  kolbysisk-next-supabase-stripe-starter hosting: label vercel, picked (asked)
  boxyhq-saas-starter-kit hosting: label (none), picked digitalocean-app-platform
  dzlau-stripe-supabase-saas-template hosting: label vercel, picked (none)
  razikus-supabase-nextjs-template hosting: label vercel, picked (asked)
  razikus-supabase-nextjs-template files: label supabase-storage, picked (asked)
  razikus-supabase-nextjs-template payments: label (none), picked paddle

What it picked, case by case:
  vercel-nextjs-subscription-payments: picked framework=nextjs, database=supabase-db, login=supabase-auth, payments=stripe; asked about files
  vercel-ai-chatbot: picked framework=nextjs, hosting=vercel
  shadcn-taxonomy: picked framework=nextjs, payments=stripe, email=postmark; asked about hosting
  mickasmt-next-saas-stripe-starter: picked framework=nextjs, database=neon, login=better-auth, payments=stripe
  ixartz-saas-boilerplate: picked framework=nextjs, login=clerk, monitoring=sentry
  nextjs-saas-starter: picked framework=nextjs, payments=stripe
  timlrx-tailwind-nextjs-starter-blog: picked framework=nextjs, hosting=github-pages
  umami: picked framework=nextjs; asked about hosting
  nextauth-example: picked framework=nextjs
  next-netlify-starter: picked framework=nextjs, hosting=netlify
  full-stack-fastapi-template: picked monitoring=sentry; asked about framework
  blazity-next-enterprise: picked framework=nextjs, hosting=vercel
  vercel-platforms: picked framework=nextjs, hosting=vercel
  clerk-nextjs-demo-app-router: picked framework=nextjs, login=clerk
  convex-tutorial: picked framework=react-vite, database=convex
  supabase-nextjs-openai-doc-search: picked framework=nextjs, database=supabase-db, login=supabase-auth, ai=openai; asked about files
  openai-realtime-console: picked framework=express; asked about ai
  precedent: picked framework=nextjs, login=clerk; asked about hosting
  once-campfire: picked framework=rails
  resend-nextjs-app-router-example: picked framework=nextjs, email=resend
  kolbysisk-next-supabase-stripe-starter: picked framework=nextjs, database=supabase-db, login=supabase-auth, payments=stripe, email=resend; asked about hosting, files
  boxyhq-saas-starter-kit: picked framework=nextjs, hosting=digitalocean-app-platform, payments=stripe, monitoring=sentry
  dzlau-stripe-supabase-saas-template: picked framework=nextjs, database=supabase-db, login=supabase-auth, payments=stripe; asked about files
  razikus-supabase-nextjs-template: picked framework=nextjs, database=supabase-db, login=supabase-auth, payments=paddle, mobile=expo; asked about hosting, files
```

Repos and commits:

- vercel-nextjs-subscription-payments: vercel/nextjs-subscription-payments at bdd0813206e47e6b218d42f15a7976c8a0d3c3eb
- vercel-ai-chatbot: vercel/ai-chatbot at a8989b522fa3672a2ae52f053105e40993b36ca1
- shadcn-taxonomy: shadcn-ui/taxonomy at 298a8857c7128a0d121e7f699dfd729f23b3966d
- mickasmt-next-saas-stripe-starter: mickasmt/next-saas-stripe-starter at c6df229ae73c207e87356d5e592779c511a9b56d
- ixartz-saas-boilerplate: ixartz/SaaS-Boilerplate at e3952a7ed5b0ef172ac4363c4644b8c334d1094b
- nextjs-saas-starter: nextjs/saas-starter at 6e33e58b1e553a41fe22e6b941a7229a002de361
- timlrx-tailwind-nextjs-starter-blog: timlrx/tailwind-nextjs-starter-blog at b45bef66b40c63b6f57c15ee8cd090682238df4c
- umami: umami-software/umami at 71b7be542490e6b7b342e4cf6873af592fbc1833
- nextauth-example: nextauthjs/next-auth-example at 39ff2b7a375c240a4741866b3818d80fc8edaa5c
- next-netlify-starter: netlify-templates/next-netlify-starter at 5b02999659497eff9211f01f4f5adfd89d57c62a
- full-stack-fastapi-template: fastapi/full-stack-fastapi-template at a79cf1cd4c4b3884b24a9361844726736ae423fb
- blazity-next-enterprise: Blazity/next-enterprise at 7ac53a55bd38c089c5ac420707cfa1f263aee5ec
- vercel-platforms: vercel/platforms at ec12e65709c8263dd3462c4d33261851b8a3157d
- clerk-nextjs-demo-app-router: clerk/clerk-nextjs-demo-app-router at 9e5619c2a22d2db2adf76271fe32f65e8d3c0183
- convex-tutorial: get-convex/convex-tutorial at 59143ccb4b33c50deddaf72b91776e05e706ec69
- supabase-nextjs-openai-doc-search: supabase-community/nextjs-openai-doc-search at 50d6bb71706b50a83c2a52dc4a7d3e426ac34adf
- openai-realtime-console: openai/openai-realtime-console at ab8b8f5852b47ec1b9ef73bf566851d0eeafddbb
- precedent: steven-tey/precedent at 3be40205d7cdf56082cd284f07f12251b9208f79
- once-campfire: basecamp/once-campfire at 8a58768a38d3a6e77cdedcf4a0d39fef66e0fe93
- resend-nextjs-app-router-example: resend/resend-nextjs-app-router-example at 2ecee0c06f62ad50dbc47c6572adcbd8dadd2f3f
- kolbysisk-next-supabase-stripe-starter: KolbySisk/next-supabase-stripe-starter at 9839fd47d282b1b41a80fb82efea80ac7d1080bc
- boxyhq-saas-starter-kit: boxyhq/saas-starter-kit at abc9b686823cbfb4973c79bc36fea37a3244be6c
- dzlau-stripe-supabase-saas-template: dzlau/stripe-supabase-saas-template at 7efcba25d7aa9f37579a2beb24c50cb49a713246
- razikus-supabase-nextjs-template: Razikus/supabase-nextjs-template at d519bf18d747bc0956346910414db68adb5a45bf
