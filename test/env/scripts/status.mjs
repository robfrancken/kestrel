#!/usr/bin/env node
import { assertComposeAvailable, compose } from '../src/compose.js';
import { SEPARATE_PROFILES } from '../src/environment.js';

assertComposeAvailable();
process.exit(compose([...SEPARATE_PROFILES.flatMap((profile) => ['--profile', profile]), 'ps']).status ?? 1);
