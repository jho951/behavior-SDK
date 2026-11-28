import { v4 as uuidv4 } from 'uuid';

export type BehaviorEvent = {
  schema_version: 1;
  event_id: string;
  event_name: string;
  occurred_at: string;
  sent_at?: string;
  project_id: string;
  environment: string;
  platform: 'web';
  sdk: { name: 'dajava-behavior'; version: string };
  session_id: string;
  anonymous_id: string;
  user_id: string | null;
  sequence: number;
  context: { url: string; screen_name?: string; locale: string; viewport: { width: number; height: number } };
  properties: Record<string, unknown>;
};

export interface BehaviorSdkOptions {
  projectId: string;
  endpoint: string;
  environment?: string;
  flushIntervalMs?: number;
  maxBatchEvents?: number;
  maxBatchBytes?: number;
  maxQueueEvents?: number;
  autoCapture?: boolean;
  enabled?: boolean;
  fetcher?: typeof fetch;
  onError?: (error: unknown) => void;
}

const SDK_VERSION = '1.0.0';
const STORAGE_KEY = 'dajava.behavior.anonymousId';

export class UserEventRecorder {
  private readonly sessionId = uuidv4();
  private readonly anonymousId: string;
  private readonly queue: BehaviorEvent[] = [];
  private readonly options: Required<Omit<BehaviorSdkOptions, 'fetcher' | 'onError'>> & Pick<BehaviorSdkOptions, 'fetcher' | 'onError'>;
  private sequence = 0;
  private userId: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private consent = true;
  private busy = false;
  private routeObserver: MutationObserver | null = null;
  private lastUrl = '';

  constructor(options: BehaviorSdkOptions) {
    if (!options.projectId || !options.endpoint) throw new Error('projectId and endpoint are required');
    this.options = {
      projectId: options.projectId,
      endpoint: options.endpoint,
      environment: options.environment ?? 'production',
      flushIntervalMs: options.flushIntervalMs ?? 1000,
      maxBatchEvents: options.maxBatchEvents ?? 50,
      maxBatchBytes: options.maxBatchBytes ?? 256 * 1024,
      maxQueueEvents: options.maxQueueEvents ?? 500,
      autoCapture: options.autoCapture ?? true,
      enabled: options.enabled ?? true,
      fetcher: options.fetcher,
      onError: options.onError,
    };
    let id = '';
    try {
      id = localStorage.getItem(STORAGE_KEY) ?? '';
      if (!id) { id = uuidv4(); localStorage.setItem(STORAGE_KEY, id); }
    } catch { id = uuidv4(); }
    this.anonymousId = id;
  }

  startRecording() {
    if (this.started || !this.options.enabled) return;
    this.started = true;
    this.timer = setInterval(() => { void this.flush(); }, this.options.flushIntervalMs);
    window.addEventListener('pagehide', this.handlePageHide);
    document.addEventListener('visibilitychange', this.handleVisibility);
    if (this.options.autoCapture) this.startAutoCapture();
  }

  track(eventName: string, properties: Record<string, unknown> = {}) {
    if (!this.started || !this.consent || !eventName) return;
    const event: BehaviorEvent = {
      schema_version: 1, event_id: uuidv4(), event_name: eventName, occurred_at: new Date().toISOString(),
      project_id: this.options.projectId, environment: this.options.environment, platform: 'web',
      sdk: { name: 'dajava-behavior', version: SDK_VERSION }, session_id: this.sessionId,
      anonymous_id: this.anonymousId, user_id: this.userId, sequence: ++this.sequence,
      context: { url: this.sanitizedUrl(), locale: navigator.language, viewport: { width: innerWidth, height: innerHeight } },
      properties,
    };
    this.queue.push(event);
    if (this.queue.length > this.options.maxQueueEvents) this.queue.splice(0, this.queue.length - this.options.maxQueueEvents);
    if (this.batchReady()) void this.flush();
  }

  identify(userId: string | null) { this.userId = userId; }
  screen(name: string, properties: Record<string, unknown> = {}) { this.track('screen.view', { ...properties, screen_name: name }); }
  setConsent(granted: boolean) {
    this.consent = granted;
    if (!granted) this.queue.length = 0;
  }

  async flush() {
    if (this.busy || !this.consent || !this.queue.length) return;
    this.busy = true;
    let batch: BehaviorEvent[] = [];
    try {
      batch = this.takeBatch();
      const events = batch.map((event) => ({ ...event, sent_at: new Date().toISOString() }));
      const response = await (this.options.fetcher ?? fetch)(this.options.endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events }), credentials: 'include', keepalive: true,
      });
      if (!response.ok) throw new Error(`Behavior SDK request failed (${response.status})`);
    } catch (error) {
      this.queue.unshift(...batch);
      this.options.onError?.(error);
    } finally { this.busy = false; }
  }

  stopRecording() {
    if (!this.started) return;
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    window.removeEventListener('pagehide', this.handlePageHide);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.routeObserver?.disconnect(); this.routeObserver = null;
    if (this.options.autoCapture) {
      document.removeEventListener('click', this.handleClick, true);
      window.removeEventListener('scroll', this.handleScroll);
    }
    void this.flush();
  }

  private takeBatch() {
    const batch: BehaviorEvent[] = [];
    let size = 2;
    while (this.queue.length && batch.length < this.options.maxBatchEvents) {
      const event = this.queue[0];
      const nextSize = JSON.stringify(event).length + 1;
      if (batch.length && size + nextSize > this.options.maxBatchBytes) break;
      batch.push(this.queue.shift()!); size += nextSize;
    }
    return batch;
  }
  private batchReady() { return this.queue.length >= this.options.maxBatchEvents || JSON.stringify(this.queue[0]).length >= this.options.maxBatchBytes; }
  private sanitizedUrl() { const url = new URL(location.href); url.search = ''; url.hash = ''; return url.toString(); }
  private handlePageHide = () => { void this.flush(); };
  private handleVisibility = () => { if (document.visibilityState === 'hidden') void this.flush(); };
  private startAutoCapture() {
    document.addEventListener('click', this.handleClick, true);
    window.addEventListener('scroll', this.handleScroll, { passive: true });
    this.lastUrl = this.sanitizedUrl();
    this.routeObserver = new MutationObserver(() => {
      const url = this.sanitizedUrl();
      if (url !== this.lastUrl) { this.lastUrl = url; this.screen(document.title || url); }
    });
    this.routeObserver.observe(document.documentElement, { childList: true, subtree: true });
    this.screen(document.title || location.pathname);
  }
  private handleClick = (event: MouseEvent) => {
    const el = event.target instanceof Element ? event.target.closest('button,a,[role="button"]') : null;
    if (!el || el.closest('[data-dajava-ignore]')) return;
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const classes = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).map((x) => `.${x}`).join('') : '';
    this.track('ui.click', { target: `${tag}${id}${classes}` });
  };
  private handleScroll = () => this.track('ui.scroll', { scroll_y: Math.round(window.scrollY), scroll_height: document.documentElement.scrollHeight });
}
