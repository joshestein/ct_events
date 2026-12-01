// Some Sources serve a different page, or none, to non-browser user agents
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// Narrower than RequestInit: headers merge as a plain object, and the timeout owns the signal
type RequestOptions = { method?: string; headers?: Record<string, string>; body?: string };

export class HttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function request(url: string, init: RequestOptions = {}): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": USER_AGENT, ...init.headers },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new HttpError(`${init.method ?? "GET"} ${url} -> HTTP ${res.status}`, res.status);
  return res;
}

export async function getText(url: string): Promise<string> {
  return (await request(url)).text();
}

export async function getJson(url: string): Promise<unknown> {
  return (await request(url)).json();
}

export async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return res.json();
}

/** Like Promise.all over items.map(fn), with at most `limit` requests in flight */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
