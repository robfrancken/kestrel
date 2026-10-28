#!/usr/bin/env node
import { assertComposeAvailable, compose } from '../src/compose.js';
import { MSSQL } from '../src/environment.js';

assertComposeAvailable();
process.exit(compose(['--profile', MSSQL.profile, 'ps']).status ?? 1);
