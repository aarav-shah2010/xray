import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface AiConfig { provider?: 'none' | 'ollama' | 'anthropic' | 'openai-compatible'; model?: string; baseUrl?: string; /** name of the env var holding the key; never the key itself */ apiKeyEnv?: string }
export interface Provider { label: string; destination: string; local: boolean; complete(system: string, user: string): Promise<string> }
const isLocal = (u: string): boolean => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u);

/** Off by default. A cloud provider is only ever used when the project config names it explicitly. */
export function createProvider(c: AiConfig | undefined, root: string): Provider | null {
  if (!c?.provider || c.provider === 'none') return null;
  if (c.provider === 'ollama') {
    const base = (c.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/$/, ''), model = c.model ?? 'qwen3.5:4b';
    return { label: model, destination: isLocal(base) ? 'Ollama on this machine' : base, local: isLocal(base), async complete(system, user) {
      const r = await fetch(`${base}/api/chat`, { method: 'POST', signal: AbortSignal.timeout(180_000), body: JSON.stringify({ model, stream: false, think: false, options: { temperature: 0, num_ctx: 16384 }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) }).catch(() => { throw new Error(`Ollama is not reachable at ${base}. Start it with "ollama serve".`); });
      const j = await r.json() as any; if (!r.ok) throw new Error(`Ollama: ${j.error ?? r.status}`); return j.message?.content ?? '';
    } };
  }
  if (c.provider === 'anthropic') {
    const model = c.model ?? 'claude-opus-5-6';
    return { label: model, destination: 'Anthropic API', local: false, async complete(system, user) {
      let Anthropic: any; const req = createRequire(path.join(root, 'package.json'));
      try { const m = await import(pathToFileURL(req.resolve('@anthropic-ai/sdk')).href); Anthropic = m.default?.default ?? m.default ?? m; } catch { throw new Error('Claude support uses the official SDK, which is not installed here. Run: npm install --save-dev @anthropic-ai/sdk'); }
      const client = new Anthropic(c.baseUrl ? { baseURL: c.baseUrl } : {}); // credentials come from the environment or an `ant auth login` profile
      const r = await client.beta.messages.create({ model, max_tokens: 16000, system, messages: [{ role: 'user', content: user }], output_config: { effort: 'medium' }, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
      if (r.stop_reason === 'refusal') throw new Error('The model declined this request.');
      const text = r.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join(''); if (r.stop_reason === 'max_tokens') throw new Error('The answer was cut off at the token limit.'); return text;
    } };
  }
  if (c.provider === 'openai-compatible') {
    if (!c.baseUrl || !c.model) throw new Error('The openai-compatible provider needs both "baseUrl" and "model" in xray.config.json.');
    const base = c.baseUrl.replace(/\/$/, ''), key = c.apiKeyEnv ? process.env[c.apiKeyEnv] : undefined;
    if (c.apiKeyEnv && !key) throw new Error(`Set the ${c.apiKeyEnv} environment variable first.`);
    return { label: c.model, destination: isLocal(base) ? 'a server on this machine' : new URL(base).host, local: isLocal(base), async complete(system, user) {
      const r = await fetch(`${base}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(180_000), headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ model: c.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) });
      if (!r.ok) throw new Error(`${new URL(base).host} answered ${r.status}`); return ((await r.json()) as any).choices?.[0]?.message?.content ?? '';
    } };
  }
  throw new Error(`Unknown AI provider "${c.provider}". Use ollama, anthropic or openai-compatible.`);
}
