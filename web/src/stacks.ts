import type { QueryClient } from "@tanstack/react-query";

// The server's rule for stack and service names (docker.ValidName). The form
// checks it first because the name becomes part of the request path.
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export function validStackName(name: string): boolean {
  return name.length <= 63 && NAME.test(name);
}

export function invalidateStackQueries(queryClient: QueryClient, name?: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["stacks"] }),
    queryClient.invalidateQueries({ queryKey: name ? ["stack", name] : ["stack"] }),
    queryClient.invalidateQueries({ queryKey: ["services"] }),
    queryClient.invalidateQueries({ queryKey: ["deploys"] }),
  ]);
}
