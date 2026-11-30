import './style.css';
import { Lbm2dDemo } from '@/ui/lbm2d-demo';

const root = document.getElementById('app');
if (!root) throw new Error('#app not found');

// Phase A: show the D2Q9 reference solver. The map / scene shell replaces
// this entry point in phase B (see todo.md).
new Lbm2dDemo(root);
