// Vite's ?raw import: a file's text, used to load the policy documents in tests.
// In its own file because env.d.ts is a module, where this would not declare anything.
declare module "*.md?raw" {
  const text: string;
  export default text;
}
