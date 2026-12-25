const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path");

/**
 * The app shares the product's own domain code (`#/domain/*` is the
 * repository's `src/domain`), so Metro also watches that folder. Packages
 * that code imports (zod) come from this app's node_modules.
 */
const repository = path.resolve(__dirname, "../..");
const config = getDefaultConfig(__dirname);
config.watchFolders = [...(config.watchFolders ?? []), path.join(repository, "src/domain")];
config.resolver.nodeModulesPaths = [path.join(__dirname, "node_modules")];

module.exports = config;
