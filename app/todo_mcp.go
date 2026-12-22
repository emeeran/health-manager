package app

import (
	"context"
	"encoding/json"

	"github.com/emeeran/health-manager/groot/core/mcp"
)

// The todo tools (groot's todo.mcp.ts): the reference for exposing a
// feature over MCP. Each tool calls the same service the HTTP routes call;
// an error (an unknown id is a 404) becomes a tool error the model reads.

// The schemas are exactly what groot's zod schemas become in tools/list
// (generated with the MCP SDK groot uses), so clients see the same tools.
const (
	schemaDraft = `"$schema":"https://json-schema.org/draft/2020-12/schema"`
	todoFields  = `"properties":{"id":{"type":"number"},"title":{"type":"string"},"completed":{"type":"boolean"},"completedAt":{"type":["string","null"]},"createdAt":{"type":"string"},"updatedAt":{"type":"string"}},"required":["id","title","completed","completedAt","createdAt","updatedAt"],"additionalProperties":false`
	todoOutput  = `{` + schemaDraft + `,"type":"object",` + todoFields + `}`
)

func yes() *bool { b := true; return &b }
func no() *bool  { b := false; return &b }

func registerTodoTools(s *mcp.Service, todos *Todos) {
	s.AddTool(mcp.Tool{
		Name:         "list_todos",
		Title:        "List todos",
		Description:  "List every todo, newest first.",
		InputSchema:  json.RawMessage(`{"type":"object",` + schemaDraft + `,"properties":{}}`),
		OutputSchema: json.RawMessage(`{` + schemaDraft + `,"type":"object","properties":{"todos":{"type":"array","items":{"type":"object",` + todoFields + `}}},"required":["todos"],"additionalProperties":false}`),
		Annotations:  &mcp.ToolAnnotations{ReadOnlyHint: yes()},
		Handler: func(ctx context.Context, _ mcp.Caller, _ json.RawMessage) (any, error) {
			list, err := todos.FindAll(ctx)
			if err != nil {
				return nil, err
			}
			return map[string]any{"todos": list}, nil
		},
	})
	s.AddTool(mcp.Tool{
		Name:         "create_todo",
		Title:        "Create todo",
		Description:  "Add a todo.",
		InputSchema:  json.RawMessage(`{"type":"object",` + schemaDraft + `,"properties":{"title":{"type":"string","minLength":1,"description":"What needs doing"}},"required":["title"]}`),
		OutputSchema: json.RawMessage(todoOutput),
		Annotations:  &mcp.ToolAnnotations{ReadOnlyHint: no(), IdempotentHint: no()},
		Handler: func(ctx context.Context, _ mcp.Caller, args json.RawMessage) (any, error) {
			var in struct {
				Title string `json:"title"`
			}
			if err := json.Unmarshal(args, &in); err != nil {
				return nil, err
			}
			return todos.Create(ctx, CreateTodoInput{Title: in.Title})
		},
	})
	s.AddTool(mcp.Tool{
		Name:         "set_todo_completed",
		Title:        "Complete or reopen a todo",
		Description:  "Mark a todo done, or reopen it.",
		InputSchema:  json.RawMessage(`{"type":"object",` + schemaDraft + `,"properties":{"id":{"type":"integer","exclusiveMinimum":0,"maximum":9007199254740991},"completed":{"type":"boolean"}},"required":["id","completed"]}`),
		OutputSchema: json.RawMessage(todoOutput),
		Annotations:  &mcp.ToolAnnotations{ReadOnlyHint: no(), IdempotentHint: yes()},
		Handler: func(ctx context.Context, _ mcp.Caller, args json.RawMessage) (any, error) {
			var in struct {
				ID        int64 `json:"id"`
				Completed bool  `json:"completed"`
			}
			if err := json.Unmarshal(args, &in); err != nil {
				return nil, err
			}
			return todos.Update(ctx, in.ID, UpdateTodoInput{Completed: &in.Completed})
		},
	})
}
