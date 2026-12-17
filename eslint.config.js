import js from '@eslint/js';
import tseslint from 'typescript-eslint';
const mediaHtmlMessage = 'Venom Media never builds HTML from text. Use JSX and plain text.';
const mediaNoHtml = [
  { selector: "JSXAttribute[name.name=/^(dangerouslySetInnerHTML|srcDoc)$/]", message: mediaHtmlMessage },
  { selector: "MemberExpression[property.name=/^(innerHTML|outerHTML)$/]", message: mediaHtmlMessage },
  { selector: "MemberExpression[computed=true][property.value=/^(innerHTML|outerHTML)$/]", message: mediaHtmlMessage },
  { selector: "Property[key.name=/^(innerHTML|outerHTML|dangerouslySetInnerHTML|srcdoc|srcDoc)$/]", message: mediaHtmlMessage },
  { selector: "CallExpression[callee.property.name=/^(insertAdjacentHTML|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe)$/]", message: mediaHtmlMessage },
  { selector: "CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]", message: mediaHtmlMessage },
  { selector: "NewExpression[callee.name='DOMParser']", message: mediaHtmlMessage },
  { selector: "Identifier[name='DOMParser']", message: mediaHtmlMessage },
];
export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'convex/_generated/**', 'src/components/ui/**', '**/.wrangler/**', 'private-data/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { globals: { process: 'readonly', console: 'readonly', window: 'readonly', document: 'readonly', URL: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' } }, rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }] } },
  // Venom Media only (apps/media/CLAUDE.md): type-aware rules, and no way to put HTML into the page. A caption, name or template
  // is plain text, so an XSS bug cannot reach the signed-in Venom Status session (IMPLEMENTATION.md section 2, "XSS rules").
  {
    files: ['apps/media/**/*.{ts,tsx}'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      'no-empty': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      'no-restricted-syntax': ['error', ...mediaNoHtml],
    },
  },
  // Files in apps/media/public are served as they are (no type checking), but get the same no-HTML rules.
  {
    files: ['apps/media/public/**/*.js'],
    rules: { 'no-restricted-syntax': ['error', ...mediaNoHtml] },
  },
);
