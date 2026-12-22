// The todo wire types: the JSON app/todos.go sends and reads. Keep them in
// step with that file (its Todo, createTodoInput and updateTodoInput).

export interface Todo {
  id: number;
  title: string;
  completed: boolean;
  /** When marked done; null while open. ISO string. */
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTodoInput {
  title: string;
  completed?: boolean;
}

/** Omitted fields stay unchanged. */
export interface UpdateTodoInput {
  title?: string;
  completed?: boolean;
}
