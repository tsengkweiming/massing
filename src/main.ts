import './style.css';

const root = document.getElementById('app');
if (!root) throw new Error('#app not found');

// Default: map + site selection (todo.md §1).
// `?lbm` shows the D2Q9 demo, `?verify` runs the GPU-vs-CPU checks.
// Each page is loaded on demand so the map does not ship the solver demos.
const params = new URLSearchParams(location.search);

async function boot(el: HTMLElement): Promise<void> {
  if (params.has('verify')) {
    const { runGpuVerifyPage } = await import('@/ui/gpu-verify-page');
    await runGpuVerifyPage(el);
  } else if (params.has('lbm')) {
    const [{ requestGpuDevice }, { Lbm2dDemo }] = await Promise.all([
      import('@/wind/lbm2d/d2q9-gpu'),
      import('@/ui/lbm2d-demo'),
    ]);
    const gpu = await requestGpuDevice();
    new Lbm2dDemo(el, {
      device: gpu?.device ?? null,
      ...(params.get('backend') === 'cpu' ? { backend: 'cpu' as const } : {}),
    });
  } else {
    const { SiteApp } = await import('@/ui/site-panel');
    const app = new SiteApp(el);
    if (import.meta.env.DEV) {
      // Debug hook for scripted checks in the browser; stripped from production builds.
      (window as unknown as Record<string, unknown>)['__massing'] = { app, map: app.map };
    }
  }
}

void boot(root);
