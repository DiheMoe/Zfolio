import { createServer, type Server } from 'node:http'

export interface OpsServerDeps {
  isReady: () => boolean
  version: string
}

export function createOpsServer(deps: OpsServerDeps): Server {
  return createServer((req, res) => {
    const pathname = req.url?.split('?')[0] ?? '/'

    if (req.method === 'GET' && pathname === '/healthz') {
      const body = JSON.stringify({ status: 'ok', version: deps.version })
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(body)
      return
    }

    if (req.method === 'GET' && pathname === '/readyz') {
      const ready = deps.isReady()
      const body = JSON.stringify({ status: ready ? 'ready' : 'not_ready', version: deps.version })
      res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(body)
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ status: 'not_found' }))
  })
}
