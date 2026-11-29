// Enforces the layer rules from spec §4: which packages each layer may depend on and import.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const rules: Record<string, string[]> = {
  core: ['zod'],
  'adapter-acp': ['@benjamim/core', '@agentclientprotocol/sdk'],
  server: [
    '@benjamim/core',
    '@benjamim/adapter-acp',
    'fastify',
    '@fastify/websocket',
    'pino',
    'zod',
  ],
  ui: ['@benjamim/core', 'react', 'react-dom'],
};

const errors: string[] = [];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const packageOf = (specifier: string): string =>
  specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : (specifier.split('/')[0] ?? specifier);

for (const [pkg, allowed] of Object.entries(rules)) {
  const manifest = JSON.parse(readFileSync(`packages/${pkg}/package.json`, 'utf8')) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  const declared = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
  for (const dep of declared) {
    if (!allowed.includes(dep)) errors.push(`packages/${pkg}: dependency "${dep}" is not allowed`);
  }
  for (const file of sourceFiles(`packages/${pkg}/src`)) {
    // Type-only imports vanish at runtime, so they cannot break the layering.
    const source = readFileSync(file, 'utf8').replace(/^import type .*$/gm, '');
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const specifier = match[1] ?? '';
      if (specifier.startsWith('.') || specifier.startsWith('node:')) {
        if (pkg === 'ui' && specifier.startsWith('node:')) {
          errors.push(`${file}: ui must not import Node built-ins ("${specifier}")`);
        }
        continue;
      }
      if (!allowed.includes(packageOf(specifier))) {
        errors.push(`${file}: import of "${specifier}" is not allowed in ${pkg}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('layer dependency rules: ok');
