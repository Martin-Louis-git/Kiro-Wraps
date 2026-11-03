// metro.config.js
// Explicitly scope Metro to this directory so it doesn't try to watch
// the parent folder (D:\Softwares\AWS\P\Kiro-Wraps\node_modules) which
// doesn't exist and causes an ENOENT crash.
const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const projectRoot = __dirname;
const config = getDefaultConfig(projectRoot);

// Only watch files inside BundesligaWrapped
config.watchFolders = [projectRoot];

// Restrict resolver to this project root
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
];

module.exports = config;
