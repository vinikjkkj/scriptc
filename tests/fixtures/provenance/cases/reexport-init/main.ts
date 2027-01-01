// A module that implements a value runs before an importer reads it, once and in Node's order, however the name reaches the
// importer: a .d.ts beside each .js, and a re-export in between.
import { before } from './via/direct_before.ts';
import { renamed } from './via/as_from.ts';
import { plain } from './via/plain_from.ts';
import { starred } from './via/star.ts';
import { chained } from './via/chain.ts';
import { kept } from './via/import_export.ts';
import { outer } from './via/import_as.ts';
import { ns } from './via/namespace.ts';
import { box } from './via/star_as.ts';
import { looped, readLooped } from './via/cycle_a.ts';
import { twice } from './via/direct_too.ts';
import { later } from './via/direct_later.ts';
import { early } from './via/direct_after.ts';
import { whole } from './via/whole.ts';
import { second } from './via/whole_as.ts';
import { greet } from './via/fn.ts';
import { marker } from './via/types_only.ts';

console.log('body');
console.log(before, renamed, plain, starred, chained, kept, outer);
console.log(ns(), box.boxed, looped, readLooped(), twice, later, early);
console.log(whole, second, greet(), marker);
