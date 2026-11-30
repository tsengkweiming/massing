import './style.css';
import { requestGpuDevice } from '@/wind/lbm2d/d2q9-gpu';
import { runGpuVerifyPage } from '@/ui/gpu-verify-page';
import { Lbm2dDemo } from '@/ui/lbm2d-demo';

const root = document.getElementById('app');
if (!root) throw new Error('#app not found');

// Phase A: show the D2Q9 solvers. The map / scene shell replaces this entry
// point in phase B (see todo.md). `?verify` runs the GPU-vs-CPU checks.
const params = new URLSearchParams(location.search);
if (params.has('verify')) {
  void runGpuVerifyPage(root);
} else {
  void requestGpuDevice().then((gpu) => {
    new Lbm2dDemo(root, {
      device: gpu?.device ?? null,
      ...(params.get('backend') === 'cpu' ? { backend: 'cpu' as const } : {}),
    });
  });
}
