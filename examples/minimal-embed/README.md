# Minimal embed

A plain Vite + React app (not part of the pnpm workspace) that embeds `<ChatPanel>` from locally
packed Benjamim packages. The whole integration is `src/main.jsx` (12 lines).

```sh
# from the repository root
pnpm pack:local                      # builds and writes .packs/*.tgz
cp agents.example.json agents.json   # then edit allowedRoots
node packages/server/dist/cli.js dev # prints the token; gateway on 127.0.0.1:7777

# in another terminal
cd examples/minimal-embed
npm install
npm run dev                          # open http://127.0.0.1:5173/#token=<token>
```
