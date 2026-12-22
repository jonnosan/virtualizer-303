import { tests, compilerTests } from './demo-tests.js';
/** @type {any} */ (window).demoTests = location.pathname.endsWith('demo-compile.html') ? compilerTests : tests;
