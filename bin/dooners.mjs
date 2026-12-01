#!/usr/bin/env node
import { main } from "../src/cli.mjs";

const [major] = process.versions.node.split(".").map(Number);
if (major < 20) {
  console.error(`dooners needs Node 20 or newer (this is ${process.versions.node}).`);
  process.exit(1);
}
process.exitCode = await main(process.argv.slice(2));
