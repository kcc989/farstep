# again

Three small helpers for Node and the browser.

```js
import { chunk, retry, slug } from "./index.js";

// Calls the function until it works, at most `attempts` times. Then it throws the last error.
await retry(() => fetch(url), { attempts: 3 });

slug("Hello, world!"); // "hello-world"

chunk([1, 2, 3, 4, 5], 2); // [[1, 2], [3, 4], [5]]
```

`npm test` runs the tests.
