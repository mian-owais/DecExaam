import { GENERATED_DIR, exportAbiAndTypes } from "./lib/frontend";

/** `npm run export`: refresh the ABI and typed bindings in the web app. */
exportAbiAndTypes();
console.log(`ABI and TypeChain bindings written to ${GENERATED_DIR}`);
