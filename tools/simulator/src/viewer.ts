/** An empty page for automated tests: exposes the whole library as window.nd. */
import * as nd from '@noidesk/core';
Object.assign(window, { nd });
console.log('VIEWER ready');
