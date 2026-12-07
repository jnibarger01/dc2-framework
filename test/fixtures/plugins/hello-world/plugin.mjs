// Example plugin: the smallest useful v2 plugin.
// Copy this folder to <DC2_PLUGIN_DIR>/hello-world/ (or point DC2_PLUGIN_DIR here) to try it.
// Tool names must start with "hello_world__" (directory name with '-' replaced by '_', then "__").
export default ({ z }) => ({
  manifest: { name: 'hello-world', version: '1.0.0', apiVersion: 1 },
  tools: [
    {
      name: 'hello_world__greet',
      risk: 'read',
      description: 'Return a greeting for a name. Example plugin showing the v2 plugin contract.',
      schema: z.object({ name: z.string().min(1).max(100) }),
      handler: async ({ name }) => `Hello, ${name}!`,
    },
  ],
});
