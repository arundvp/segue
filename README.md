# Segue

A browser teleprompter that rewrites the unspoken part of a talk after each
sentence the speaker says. It tracks the script against speech, and when the
speaker drifts, skips a point, or falls behind the clock, it asks a language
model for a rewrite of what comes next. A plain-code verifier decides whether a
rewrite may be shown; the next two lines stay frozen.

## Run it

```bash
git clone https://github.com/arundvp/segue.git
cd segue
npm install
cp .env.example .env      # then put a Fireworks key in .env
npm test                  # all tests pass without any API key
npm run dev               # starts the server and the page
npm run bench             # runs the replay benchmark (needs the key)
```

Built with AI coding assistance through Fireworks Nexus.
