import React from 'react';

/**
 * Set to true when a legacy GAD/DWG wizard is rendered inside ProjectWorkspaceShell
 * so nested pages suppress duplicate outer AppHeaders.
 */
export const EmbeddedShellContext = React.createContext<boolean>(false);
