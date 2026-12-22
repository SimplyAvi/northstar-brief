export const BUFFER_URL = 'https://api.buffer.com'
/** Buffer Free lets each channel hold 10 scheduled posts; a paid plan raises it, and the limit shown then needs changing here. */
export const FREE_QUEUE_LIMIT = 10

export interface BufferChannel { id: string; name: string; service: string; disconnected: boolean }
export interface BufferOrganization { id: string; name: string }
export type BufferStatus = 'draft' | 'error' | 'needs_approval' | 'scheduled' | 'sending' | 'sent'
export interface BufferPost { id: string; status: BufferStatus; dueAt: string | null; sentAt: string | null }

/** `graphql` marks an answer Buffer gave about the request itself (such as an unknown post), as opposed to a failed connection or a refused key. */
export class BufferError extends Error {
  readonly graphql: boolean
  constructor(message: string, graphql = false) { super(message); this.graphql = graphql }
}

type Fetcher = typeof fetch

/** The only code that talks to Buffer's GraphQL API (https://developers.buffer.com), so tests point it at a local stand-in. */
export class BufferClient {
  private readonly key: string
  private readonly baseUrl: string
  private readonly fetcher: Fetcher
  constructor(key: string, baseUrl = BUFFER_URL, fetcher: Fetcher = fetch) { this.key = key; this.baseUrl = baseUrl; this.fetcher = fetcher }

  private async query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const response = await this.fetcher(this.baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.key}` },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 401 || response.status === 403) throw new BufferError('Buffer refused the key. Save a new key in Settings.')
    if (!response.ok) throw new BufferError(`Buffer answered ${response.status}`)
    const body = (await response.json()) as { data?: T; errors?: Array<{ message?: string }> }
    if (body.errors?.length) throw new BufferError(`Buffer: ${body.errors.map((e) => e.message).join('; ')}`, true)
    if (!body.data) throw new BufferError('Buffer sent no data')
    return body.data
  }

  async organizations(): Promise<BufferOrganization[]> {
    const data = await this.query<{ account: { organizations: Array<{ id: string; name: string }> } }>(
      'query { account { organizations { id name } } }')
    return data.account.organizations.map((o) => ({ id: o.id, name: o.name }))
  }

  async channels(organizationId: string): Promise<BufferChannel[]> {
    const data = await this.query<{ channels: Array<{ id: string; name: string; displayName?: string | null; service: string; isDisconnected: boolean }> }>(
      'query ($input: ChannelsInput!) { channels(input: $input) { id name displayName service isDisconnected } }', { input: { organizationId } })
    return data.channels.map((c) => ({ id: c.id, name: c.displayName || c.name, service: c.service, disconnected: c.isDisconnected }))
  }

  /** Posts waiting in one channel's queue; Buffer pages at 100, far above the Free limit of 10. */
  async scheduledCount(organizationId: string, channelId: string): Promise<number> {
    const data = await this.query<{ posts: { edges: Array<unknown> | null } }>(
      'query ($input: PostsInput!) { posts(first: 100, input: $input) { edges { node { id } } } }',
      { input: { organizationId, filter: { channelIds: [channelId], status: ['scheduled'] } } })
    return data.posts.edges?.length ?? 0
  }

  async createScheduledPost(channelId: string, text: string, dueAt: Date): Promise<BufferPost> {
    const data = await this.query<{ createPost: { post?: { id: string; status?: BufferStatus; dueAt?: string | null }; message?: string } }>(
      `mutation ($input: CreatePostInput!) { createPost(input: $input) { ... on PostActionSuccess { post { id status dueAt } } ... on MutationError { message } } }`,
      { input: { channelId, text, schedulingType: 'automatic', mode: 'customScheduled', dueAt: dueAt.toISOString() } })
    const result = data.createPost
    if (!result.post) throw new BufferError(result.message ?? 'Buffer did not create the post')
    return { id: result.post.id, status: result.post.status ?? 'scheduled', dueAt: result.post.dueAt ?? dueAt.toISOString(), sentAt: null }
  }

  async post(id: string): Promise<BufferPost> {
    const data = await this.query<{ post: { id: string; status: BufferStatus; dueAt: string | null; sentAt: string | null } }>(
      'query ($input: PostInput!) { post(input: $input) { id status dueAt sentAt } }', { input: { id } })
    return data.post
  }
}
