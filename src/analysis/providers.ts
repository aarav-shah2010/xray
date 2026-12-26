export interface AiConfig { provider?: 'none' | 'ollama' | 'anthropic' | 'openai' | 'openai-compatible'; model?: string; baseUrl?: string; /** name of the env var holding the key; never the key itself */ apiKeyEnv?: string }
export interface Provider { label: string; destination: string; local: boolean; complete(system: string, user: string): Promise<string> }
const isLocal = (u: string): boolean => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u);

/** Off by default. A cloud provider is only ever used when the project config names it explicitly. */
export function createProvider(c: AiConfig | undefined, _root: string): Provider | null {
  if (!c?.provider || c.provider === 'none') return null;
  if (c.provider === 'ollama') {
    const base = (c.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/$/, ''), model = c.model ?? 'qwen3.5:4b';
    return { label: model, destination: isLocal(base) ? 'Ollama on this machine' : base, local: isLocal(base), async complete(system, user) {
      const r = await fetch(`${base}/api/chat`, { method: 'POST', signal: AbortSignal.timeout(180_000), body: JSON.stringify({ model, stream: false, think: false, options: { temperature: 0, num_ctx: 16384 }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) }).catch(() => { throw new Error(`Ollama is not reachable at ${base}. Start it with "ollama serve".`); });
      const j = await r.json() as any; if (!r.ok) throw new Error(`Ollama: ${j.error ?? r.status}`); return j.message?.content ?? '';
    } };
  }
  if (c.provider === 'anthropic') {
    const base = (c.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, ''), model = c.model ?? 'claude-sonnet-4-5-20250929';
    const envName = c.apiKeyEnv ?? 'ANTHROPIC_API_KEY', key = process.env[envName];
    if (!key) throw new Error(`Set the ${envName} environment variable first.`);
    return { label: model, destination: isLocal(base) ? 'a server on this machine' : 'Anthropic API', local: isLocal(base), async complete(system, user) {
      const r = await fetch(`${base}/v1/messages`, { method: 'POST', signal: AbortSignal.timeout(180_000), headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model, max_tokens: 4096, system, messages: [{ role: 'user', content: user }] }) });
      const j = await r.json() as any; if (!r.ok) throw new Error(`Anthropic: ${j.error?.message ?? r.status}`);
      if (j.stop_reason === 'refusal') throw new Error('The model declined this request.');
      const text = (j.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
      if (j.stop_reason === 'max_tokens') throw new Error('The answer was cut off at the token limit.'); return text;
    } };
  }
  if (c.provider === 'openai' || c.provider === 'openai-compatible') {
    const isOpenAI = c.provider === 'openai';
    const base = (c.baseUrl ?? (isOpenAI ? 'https://api.openai.com/v1' : '')).replace(/\/$/, '');
    const model = c.model ?? (isOpenAI ? 'gpt-4o-mini' : '');
    if (!base || !model) throw new Error('The openai-compatible provider needs both "baseUrl" and "model" in xray.config.json.');
    const envName = c.apiKeyEnv ?? (isOpenAI ? 'OPENAI_API_KEY' : undefined);
    const key = envName ? process.env[envName] : undefined;
    if (envName && !key) throw new Error(`Set the ${envName} environment variable first.`);
    return { label: model, destination: isLocal(base) ? 'a server on this machine' : new URL(base).host, local: isLocal(base), async complete(system, user) {
      const r = await fetch(`${base}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(180_000), headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) });
      if (!r.ok) throw new Error(`${new URL(base).host} answered ${r.status}`); return ((await r.json()) as any).choices?.[0]?.message?.content ?? '';
    } };
  }
  throw new Error(`Unknown AI provider "${c.provider}". Use ollama, anthropic, openai or openai-compatible.`);
}
