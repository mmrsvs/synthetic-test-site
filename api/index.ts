import site from '../src/index.js'

// Vercel calls this for every path through the rewrite in vercel.json.
export const GET = (request: Request) => site.fetch(request)
