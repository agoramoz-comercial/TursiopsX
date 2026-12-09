/** Limitador em memória (por instância). Em produção multi-instância: Redis ou WAF. */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(private max: number, private windowMs: number) {}
  take(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || h.reset <= now) { this.hits.set(key, { n: 1, reset: now + this.windowMs }); return true; }
    h.n++; return h.n <= this.max;
  }
}
