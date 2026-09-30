#!/usr/bin/env node
// Stand-in for a command whose tool arrives in a later work package (spec 05-work-plan.md).
import { pathToFileURL } from 'node:url';

/**
 * @param {string} what
 * @param {string} workPackage
 */
export function placeholderMessage(what, workPackage) {
  return `${what}: not implemented yet (WP ${workPackage})`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [what, workPackage] = process.argv.slice(2);
  if (!what || !workPackage) {
    console.error('Usage: node scripts/placeholder.mjs "<command>" <work package id>');
    process.exit(2);
  }
  console.log(placeholderMessage(what, workPackage));
}
