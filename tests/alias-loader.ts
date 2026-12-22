import type { ResolveHook } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '../src');
const SCRAPER = path.resolve(import.meta.dirname, '../scraper');

// Mirrors the "@/" and "@scraper/" aliases declared in tsconfig.json so src modules load under plain Node.
export const resolve: ResolveHook = (specifier, context, nextResolve) => {
    if (specifier.startsWith('@/')) {
        return nextResolve(pathToFileURL(path.join(SRC, specifier.slice(2))).href, context);
    }
    if (specifier.startsWith('@scraper/')) {
        return nextResolve(pathToFileURL(path.join(SCRAPER, specifier.slice('@scraper/'.length))).href, context);
    }
    return nextResolve(specifier, context);
}
