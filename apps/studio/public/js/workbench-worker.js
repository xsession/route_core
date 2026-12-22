// Tries the cables of the 3D bench beside the page, so that it can be used meanwhile. For each cable first how it lies
// now, then with every door in all its positions.
import { testCable, TriangleGrid } from './workbench.js';
const page = self;
let grids = new Map();
page.onmessage = ({ data }) => {
    if (data.kind === 'models') {
        grids = new Map([...data.triangles].map(([id, triangles]) => [id, new TriangleGrid(triangles)]));
        return;
    }
    const { turn, bench, cable } = data, key = cable.key;
    try {
        const doors = bench.bodies.some((body) => body.hinge);
        page.postMessage({ turn, key, report: testCable(bench, cable, grids, { sweep: false }), done: !doors });
        if (doors)
            page.postMessage({ turn, key, report: testCable(bench, cable, grids), done: true });
    }
    catch (error) {
        page.postMessage({ turn, key, report: null, done: true, error: error instanceof Error ? error.message : String(error) });
    }
};
//# sourceMappingURL=workbench-worker.js.map