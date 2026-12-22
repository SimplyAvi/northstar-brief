import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface StandInPost { id: string; channelId: string; text: string; dueAt: string; status: string }
export interface StandInRequest { operation: string; auth: string; variables: Record<string, any> }

/**
 * A local stand-in for Buffer's GraphQL API (https://developers.buffer.com): it answers the five operations the app
 * sends, keeps created posts in memory and records every request. It checks the bearer key, so a wrong key gets a 401.
 */
export class BufferStandIn {
  readonly posts: StandInPost[] = []
  readonly requests: StandInRequest[] = []
  channels = [
    { id: 'ch-x', name: 'northstar', displayName: 'Northstar on X', service: 'twitter', isDisconnected: false },
    { id: 'ch-li', name: 'northstar-li', displayName: 'Northstar on LinkedIn', service: 'linkedin', isDisconnected: false },
  ]
  /** Posts the stand-in already holds for a channel before the test starts, as a nearly full queue would. */
  preloaded: Record<string, number> = {}
  rejectNext: string | null = null
  /** When set, every request answers this system error code instead of its normal data. */
  failWith: string | null = null
  failPosts = false
  private server: Server | null = null

  readonly key: string
  constructor(key: string) { this.key = key }

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const auth = req.headers.authorization ?? ''
        // Buffer answers a bad key with HTTP 200 and an UNAUTHORIZED error, as its error guide documents.
        if (auth !== `Bearer ${this.key}`) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: null, errors: [{ message: 'Not authorized', extensions: { code: 'UNAUTHORIZED' } }] })); return }
        const { query, variables } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { query: string; variables: Record<string, any> }
        const operation = /createPost\(/.test(query) ? 'createPost' : /posts\(/.test(query) ? 'posts' : /post\(/.test(query) ? 'post' : /channels\(/.test(query) ? 'channels' : 'account'
        this.requests.push({ operation, auth, variables })
        if (this.failWith || (this.failPosts && operation === 'posts')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: null, errors: [{ message: 'Something went wrong', extensions: { code: this.failWith ?? 'UNEXPECTED' } }] })); return }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(this.answer(operation, variables)))
      })
    })
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  stop() { this.server?.close() }

  private answer(operation: string, variables: Record<string, any>) {
    switch (operation) {
      case 'account': return { data: { account: { organizations: [{ id: 'org-1', name: 'Personal' }] } } }
      case 'channels': return { data: { channels: this.channels } }
      case 'posts': {
        const channelId = variables.input.filter.channelIds[0] as string
        const count = (this.preloaded[channelId] ?? 0) + this.posts.filter((p) => p.channelId === channelId && p.status === 'scheduled').length
        return { data: { posts: { edges: Array.from({ length: count }, (_, i) => ({ node: { id: `q${i}` } })) } } }
      }
      case 'createPost': {
        const input = variables.input as { channelId: string; text: string; dueAt: string }
        if (this.rejectNext) { const message = this.rejectNext; this.rejectNext = null; return { data: { createPost: { message } } } }
        const post = { id: `post-${this.posts.length + 1}`, channelId: input.channelId, text: input.text, dueAt: input.dueAt, status: 'scheduled' }
        this.posts.push(post)
        return { data: { createPost: { post: { id: post.id, status: post.status, dueAt: post.dueAt } } } }
      }
      default: {
        const post = this.posts.find((p) => p.id === variables.input.id)
        return post ? { data: { post: { id: post.id, status: post.status, dueAt: post.dueAt, sentAt: post.status === 'sent' ? post.dueAt : null } } } : { errors: [{ message: 'Post not found', extensions: { code: 'NOT_FOUND' } }] }
      }
    }
  }
}
