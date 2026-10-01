#!/usr/bin/env node
import { assertComposeAvailable, compose } from '../src/compose.js';

assertComposeAvailable();
process.exit(compose(['ps']).status ?? 1);
