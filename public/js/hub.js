// Live connection to the server. Reconnects by itself and notices when the phone has silently lost signal.
export class Hub {
  constructor() { this.handlers = {}; this.waiting = new Map(); this.next = 1; this.tries = 0; this.state = 'Disconnected'; this.down = []; this.up = []; this.running = false; }
  on(name, handler) { this.handlers[name] = handler; }
  onreconnecting(f) { this.down.push(f); }
  onreconnected(f) { this.up.push(f); }
  /** Runs on every new connection, before anything else is sent. */
  onopen(f) { this.opened = f; }

  /** Resolves to true once connected, or false when the first try failed. It keeps trying either way. */
  start() {
    this.running = true;
    addEventListener('online', this.wake = () => { if (this.running && this.state !== 'Connected') this.open(); });
    return new Promise(resolve => { this.first = resolve; this.open(); });
  }
  stop() { this.running = false; removeEventListener('online', this.wake); clearTimeout(this.retry); this.lost(); }

  /** Call when the app is back on the screen: a connection that went quiet in the meantime is replaced straight away. */
  check() {
    if (!this.running) return;
    if (this.state === 'Connected') { if (Date.now() - this.heard > 15000) this.lost(); } else if (this.state === 'Disconnected') this.open();
  }

  open() {
    clearTimeout(this.retry);
    this.socket?.close();
    const socket = this.socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/hub`);
    this.state = 'Connecting';
    clearTimeout(this.slow);
    this.slow = setTimeout(() => { if (socket === this.socket && this.state === 'Connecting') this.lost(); }, 10000);
    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.state = 'Connected'; this.tries = 0; this.heard = Date.now();
      clearInterval(this.beat);
      this.beat = setInterval(() => { if (Date.now() - this.heard > 25000) this.lost(); else socket.send('ping'); }, 8000);
      this.opened?.();
      if (this.first) { this.first(true); this.first = null; } else this.up.forEach(f => f());
    };
    socket.onmessage = e => {
      if (socket !== this.socket) return;
      this.heard = Date.now();
      if (e.data === 'pong') return;
      const [name, ...args] = JSON.parse(e.data);
      if (name === 'reply') { this.waiting.get(args[0])?.resolve(args[1]); this.waiting.delete(args[0]); }
      else this.handlers[name]?.(...args);
    };
    socket.onclose = () => { if (socket === this.socket) this.lost(); };
  }

  lost() {
    const was = this.state, socket = this.socket;
    this.socket = null; this.state = 'Disconnected';
    clearInterval(this.beat); clearTimeout(this.slow);
    socket?.close();
    for (const w of this.waiting.values()) w.reject(new Error('No connection. Check your signal and try again.'));
    this.waiting.clear();
    if (!this.running) return;
    if (this.first) { this.first(false); this.first = null; } else if (was === 'Connected') this.down.forEach(f => f());
    this.retry = setTimeout(() => this.open(), [300, 1000, 3000][this.tries++] ?? 6000);
    if (this.tries === 3) this.onrefused?.();
  }

  /** Sends without waiting for an answer. */
  async send(method, ...args) { this.write([0, method, ...args]); }
  /** Sends and waits for the server's answer. */
  invoke(method, ...args) {
    return new Promise((resolve, reject) => {
      const id = this.next++, timer = setTimeout(() => { this.waiting.delete(id); reject(new Error('No answer from the server. Try again.')); }, 10000);
      const done = f => v => { clearTimeout(timer); f(v); };
      this.waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      try { this.write([id, method, ...args]); } catch (e) { this.waiting.delete(id); done(reject)(e); }
    });
  }
  write(message) {
    if (this.state !== 'Connected') throw new Error('No connection. Check your signal and try again.');
    this.socket.send(JSON.stringify(message));
  }
}
