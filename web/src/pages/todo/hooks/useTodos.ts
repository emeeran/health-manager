import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@groot/shell/lib/api";
import type { CreateTodoInput, Todo, UpdateTodoInput } from "../types";

export type { Todo };

/** The React Query key of the todo list; every todo mutation invalidates it. */
export const TODOS_KEY = ["todos"] as const;

export function useTodos() {
  return useQuery({
    queryKey: TODOS_KEY,
    queryFn: () => apiClient.get<Todo[]>("/todos"),
  });
}

/**
 * The todo API calls. They reject on failure; the page runs them through
 * `useAction` (`@groot/shell/lib/feedback`), which toasts and invalidates
 * `TODOS_KEY`.
 */
export const todosApi = {
  create: (input: CreateTodoInput) => apiClient.post<Todo>("/todos", input),
  update: ({ id, data }: { id: number; data: UpdateTodoInput }) =>
    apiClient.put<Todo>(`/todos/${id}`, data),
  remove: (id: number) => apiClient.delete(`/todos/${id}`),
};
