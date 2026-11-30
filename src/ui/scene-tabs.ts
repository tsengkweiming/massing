/** Right-hand tab container in the 3D view (風場 / 法規量體). */

import type { SiteScene } from '@/scene/site-scene';

export class SceneTabs {
  readonly hosts: Record<string, HTMLElement> = {};
  /** Called whenever a tab is shown. */
  onShow: ((id: string) => void) | null = null;
  private readonly buttons: Record<string, HTMLButtonElement> = {};

  constructor(scene: SiteScene, tabs: { id: string; label: string }[], initial: string) {
    const root = document.createElement('div');
    root.className = 'absolute right-3 top-16 w-80 max-h-[calc(100%-5rem)] overflow-y-auto rounded bg-neutral-900/90 p-3 flex flex-col gap-2';
    const bar = document.createElement('div');
    bar.className = 'flex gap-1';
    root.append(bar);
    for (const t of tabs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t.label;
      b.className = 'rounded px-2.5 py-1 text-xs text-neutral-200 hover:bg-neutral-700 aria-pressed:bg-teal-700 aria-pressed:text-white';
      b.addEventListener('click', () => this.show(t.id));
      bar.append(b);
      this.buttons[t.id] = b;
      const host = document.createElement('div');
      root.append(host);
      this.hosts[t.id] = host;
    }
    scene.root.append(root);
    this.show(initial);
  }

  show(id: string): void {
    for (const [k, host] of Object.entries(this.hosts)) host.hidden = k !== id;
    for (const [k, b] of Object.entries(this.buttons)) b.setAttribute('aria-pressed', String(k === id));
    this.onShow?.(id);
  }
}
