export class InvalidWorkspaceIdError extends Error {
  readonly code = 'INVALID_PROJECT_ID';

  constructor(message = 'Invalid project workspace identifier.') {
    super(message);
    this.name = 'InvalidWorkspaceIdError';
  }
}

export class ProjectNotFoundError extends Error {
  readonly code = 'PROJECT_NOT_FOUND';

  constructor(message = 'Project workspace not found.') {
    super(message);
    this.name = 'ProjectNotFoundError';
  }
}
