import { Named as Assigned } from "fieldsassign";
import { Named as Defined } from "fieldsdefine";

console.log(new Assigned("kept").describe());
console.log(new Defined("dropped").describe());
