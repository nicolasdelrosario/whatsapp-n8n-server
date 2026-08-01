const requests = new Map<string, number>();

export const recordRequest = (method: string, status: number): void => {
  const key = `${method}_${status}`;
  requests.set(key, (requests.get(key) ?? 0) + 1);
};

export const renderMetrics = (): string => {
  const lines = ["# TYPE http_requests_total counter"];

  for (const [key, count] of requests) {
    const [method, status] = key.split("_");
    lines.push(
      `http_requests_total{method="${method}",status="${status}"} ${count}`,
    );
  }

  return `${lines.join("\n")}\n`;
};
