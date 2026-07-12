import {
  DatabaseNode,
  ExternalNode,
  FunctionNode,
  ModuleNode,
  ObjectNode,
  VariableNode,
} from "./nodes.jsx";

export const nodeTypes = {
  functionNode: FunctionNode,
  databaseNode: DatabaseNode,
  externalNode: ExternalNode,
  variableNode: VariableNode,
  objectNode: ObjectNode,
  moduleNode: ModuleNode,
};
