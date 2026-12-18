// Serves the site on plain Node, for `npm run dev` and the browser tests. Node strips the
// TypeScript types of src/index.ts itself, so this needs no build step.
import { createServer } from 'node:http'
import site from '../src/index.ts'

const port = Number(process.env.PORT ?? 3100)

createServer(async (request, response) => {
  const result = await site.fetch(new Request(`http://localhost:${port}${request.url}`, { method: request.method }))
  response.writeHead(result.status, Object.fromEntries(result.headers))
  response.end(Buffer.from(await result.arrayBuffer()))
}).listen(port, () => console.log(`Synthetic test site on http://localhost:${port}`))
