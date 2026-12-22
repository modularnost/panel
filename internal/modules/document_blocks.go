package modules

import "fmt"

const maxContainerDepth = 8

func checkDocumentBlocks(blocks []map[string]any) error {
	count := 0
	for i, block := range blocks {
		if err := checkDocumentBlock(block, 0, nil, &count); err != nil {
			return fmt.Errorf("block %d: %w", i, err)
		}
	}
	return nil
}

func checkDocumentBlock(block map[string]any, depth int, names map[string]bool, count *int) error {
	*count++
	if *count > MaxBlocks {
		return fmt.Errorf("the document has more than %d blocks", MaxBlocks)
	}
	kind, _ := block["type"].(string)
	if kind == "" {
		return fmt.Errorf("block has no type")
	}
	if err := checkChart(block); err != nil {
		return err
	}
	if kind == "password" {
		delete(block, "value")
	}
	if names == nil && kind == "password" {
		return fmt.Errorf("password field outside form")
	}
	if names == nil {
		switch kind {
		case "text", "textarea", "select", "number", "switch", "multiselect":
			if _, exists := block["name"]; exists {
				return fmt.Errorf("field outside form")
			}
		}
	}
	if names != nil {
		switch kind {
		case "text", "textarea", "select", "password", "number", "switch", "multiselect":
			if kind == "password" {
				if _, exists := block["name"]; !exists {
					return fmt.Errorf("password field requires a name")
				}
			}
			if raw, exists := block["name"]; exists {
				name, ok := raw.(string)
				if !ok || name == "" || names[name] || len(names) >= MaxActionValues {
					return fmt.Errorf("invalid or duplicate form field name")
				}
				names[name] = true
			}
		case "button":
			if _, exists := block["values"]; exists {
				return fmt.Errorf("a form button cannot have fixed values")
			}
		}
	}
	switch kind {
	case "group", "row", "collapse", "form":
		if depth >= maxContainerDepth {
			return fmt.Errorf("containers exceed %d levels", maxContainerDepth)
		}
		if kind == "form" {
			if names != nil {
				return fmt.Errorf("forms cannot nest")
			}
			names = make(map[string]bool)
			if _, children := block["children"]; children {
				if _, fields := block["fields"]; fields {
					return fmt.Errorf("a form cannot have both fields and children")
				}
				if _, action := block["action"]; action {
					return fmt.Errorf("a composed form cannot have an action")
				}
			} else if fields, exists := block["fields"]; exists {
				return checkBlockChildren(fields, depth+1, names, count, true)
			}
		}
		return checkBlockChildren(block["children"], depth+1, names, count, false)
	}
	return nil
}

func checkBlockChildren(raw any, depth int, names map[string]bool, count *int, fields bool) error {
	children, ok := raw.([]any)
	if !ok {
		return fmt.Errorf("container requires an array of blocks")
	}
	for i, child := range children {
		block, ok := child.(map[string]any)
		if !ok {
			return fmt.Errorf("child %d is not a block", i)
		}
		if fields {
			switch block["type"] {
			case "form", "group", "row", "collapse":
				return fmt.Errorf("a legacy field cannot be a container")
			}
			if raw, exists := block["name"]; exists {
				name, ok := raw.(string)
				if !ok || name == "" || names[name] || len(names) >= MaxActionValues {
					return fmt.Errorf("invalid or duplicate form field name")
				}
				names[name] = true
			}
			if block["type"] == "password" {
				delete(block, "value")
			}
			*count++
			if *count > MaxBlocks {
				return fmt.Errorf("the document has more than %d blocks", MaxBlocks)
			}
			continue
		}
		if err := checkDocumentBlock(block, depth, names, count); err != nil {
			return fmt.Errorf("child %d: %w", i, err)
		}
	}
	return nil
}
