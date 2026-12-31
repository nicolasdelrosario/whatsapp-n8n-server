const specUrl = "/api/v1/openapi.json";
// Pinned with its hash because users type their API key into this page.
const scalarUrl =
  "https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.89.0/dist/browser/standalone.js";
const scalarIntegrity =
  "sha384-xe2T/vWpnA8/GyHv6E94/qAF/Ajwj9UzVI2Q5fRon0voFzu5RRIIc+3+XDsFp5zB";

const jsonResponse = (description: string, schema: string) => ({
  description,
  content: {
    "application/json": { schema: { $ref: `#/components/schemas/${schema}` } },
  },
});

const protectedResponses = {
  401: { $ref: "#/components/responses/Unauthorized" },
  429: { $ref: "#/components/responses/RateLimited" },
};

const protectedPostResponses = {
  ...protectedResponses,
  409: { $ref: "#/components/responses/IdempotencyConflict" },
  413: { $ref: "#/components/responses/BodyTooLarge" },
};

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "WhatsApp n8n Server API",
    version: "1.0.0",
    description:
      "REST API for automating WhatsApp messaging through whatsapp-web.js and n8n.",
  },
  servers: [{ url: "/api/v1" }],
  tags: [
    {
      name: "System",
      description: "Health and documentation endpoints.",
    },
    {
      name: "WhatsApp",
      description:
        "Endpoints for QR access, sending, replying and broadcasting messages.",
    },
  ],
  paths: {
    "/": {
      get: {
        tags: ["System"],
        summary: "Redirect to the Scalar documentation UI.",
        responses: {
          302: {
            description: "Redirect to the documentation page.",
          },
        },
      },
    },
    "/health": {
      get: {
        tags: ["System"],
        summary: "Check server health.",
        responses: {
          200: {
            description: "Server is healthy.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/HealthResponse" },
              },
            },
          },
        },
      },
    },
    "/health/live": {
      get: {
        tags: ["System"],
        summary: "Check HTTP process liveness.",
        responses: { 200: { description: "HTTP process is live." } },
      },
    },
    "/health/ready": {
      get: {
        tags: ["System"],
        summary: "Check WhatsApp readiness.",
        responses: {
          200: { description: "WhatsApp client is ready." },
          503: { description: "WhatsApp client is not ready." },
        },
      },
    },
    "/metrics": {
      get: {
        tags: ["System"],
        summary: "Expose Prometheus request counters.",
        responses: {
          200: {
            description: "Prometheus text metrics.",
            content: { "text/plain": { schema: { type: "string" } } },
          },
        },
      },
    },
    "/qr-code": {
      get: {
        tags: ["WhatsApp"],
        summary: "Get the current WhatsApp QR state.",
        security: [{ apiKeyAuth: [] }],
        responses: {
          ...protectedResponses,
          200: jsonResponse(
            "QR available or WhatsApp already connected.",
            "QrCodeResponse",
          ),
          202: jsonResponse("QR unavailable yet.", "QrCodeResponse"),
        },
      },
    },
    "/status": {
      get: {
        tags: ["WhatsApp"],
        summary: "Get the current WhatsApp connection status.",
        security: [{ apiKeyAuth: [] }],
        responses: {
          ...protectedResponses,
          200: {
            description: "Current WhatsApp connection status.",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/WhatsappStatusResponse",
                },
              },
            },
          },
        },
      },
    },
    "/send-message": {
      post: {
        tags: ["WhatsApp"],
        summary: "Send a message to a WhatsApp chat.",
        security: [{ apiKeyAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/SendMessageRequest" },
              examples: {
                default: {
                  summary: "Send a text message",
                  value: {
                    chatId: "51123456789",
                    message: "Hello from WhatsApp n8n Server",
                  },
                },
              },
            },
          },
        },
        responses: {
          ...protectedPostResponses,
          200: {
            description: "Message sent successfully.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/SendMessageResponse" },
              },
            },
          },
          400: { description: "Invalid request data." },
          404: { description: "Recipient not found." },
          500: { description: "Unexpected server error." },
          503: { $ref: "#/components/responses/WhatsAppNotReady" },
        },
      },
    },
    "/reply-message": {
      post: {
        tags: ["WhatsApp"],
        summary: "Reply to an existing WhatsApp message.",
        security: [{ apiKeyAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ReplyMessageRequest" },
              examples: {
                default: {
                  summary: "Reply to a message",
                  value: {
                    chatId: "51123456789",
                    messageId: "MESSAGE_ID",
                    message: "This is a reply from WhatsApp n8n Server",
                  },
                },
              },
            },
          },
        },
        responses: {
          ...protectedPostResponses,
          200: {
            description: "Reply sent successfully.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ReplyMessageResponse" },
              },
            },
          },
          400: { description: "Invalid request data." },
          404: { description: "Target message not found." },
          500: { description: "Unexpected server error." },
          503: { $ref: "#/components/responses/WhatsAppNotReady" },
        },
      },
    },
    "/broadcast-message": {
      post: {
        tags: ["WhatsApp"],
        summary: "Send the same message to multiple chats.",
        security: [{ apiKeyAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/BroadcastMessageRequest" },
              examples: {
                default: {
                  summary: "Broadcast to several chats",
                  value: {
                    chatIds: ["51123456789", "51987654321", "51555666777"],
                    message: "Hello everyone from WhatsApp n8n Server.",
                  },
                },
              },
            },
          },
        },
        responses: {
          ...protectedPostResponses,
          202: {
            description: "Broadcast queued successfully.",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/BroadcastQueuedResponse",
                },
              },
            },
          },
          400: { description: "Invalid request data." },
          500: { description: "Unexpected server error." },
        },
      },
    },
    "/broadcasts/{id}": {
      get: {
        tags: ["WhatsApp"],
        summary: "Get broadcast job status.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          ...protectedResponses,
          200: {
            description: "Current broadcast job state.",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/BroadcastJobResponse",
                },
              },
            },
          },
          404: { description: "Broadcast job not found." },
        },
      },
    },
    "/instances": {
      get: {
        tags: ["WhatsApp"],
        summary: "List registered WhatsApp instances.",
        security: [{ apiKeyAuth: [] }],
        responses: {
          ...protectedResponses,
          200: jsonResponse(
            "Registered instance IDs, including default.",
            "InstancesResponse",
          ),
        },
      },
      post: {
        tags: ["WhatsApp"],
        summary: "Register a WhatsApp instance.",
        security: [{ apiKeyAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/InstanceRequest" },
            },
          },
        },
        responses: {
          ...protectedPostResponses,
          201: jsonResponse("Instance registered.", "InstanceResponse"),
          400: jsonResponse(
            "Invalid instance ID or request body.",
            "ErrorResponse",
          ),
        },
      },
    },
    "/instances/{instanceId}/status": {
      get: {
        tags: ["WhatsApp"],
        summary: "Get an instance connection status.",
        security: [{ apiKeyAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/InstanceId" }],
        responses: {
          ...protectedResponses,
          200: jsonResponse(
            "Current instance status.",
            "WhatsappStatusResponse",
          ),
          400: jsonResponse("Invalid instance ID.", "ErrorResponse"),
        },
      },
    },
    "/instances/{instanceId}/qr": {
      get: {
        tags: ["WhatsApp"],
        summary: "Get an instance QR state.",
        security: [{ apiKeyAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/InstanceId" }],
        responses: {
          ...protectedResponses,
          200: jsonResponse(
            "QR available or WhatsApp already connected.",
            "QrCodeResponse",
          ),
          202: jsonResponse("QR unavailable yet.", "QrCodeResponse"),
          400: jsonResponse("Invalid instance ID.", "ErrorResponse"),
        },
      },
    },
    "/instances/{instanceId}/connect": {
      post: {
        tags: ["WhatsApp"],
        summary: "Connect an instance.",
        description:
          "Starts a connection in the background. Poll the instance status and QR endpoints for progress.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          { $ref: "#/components/parameters/InstanceId" },
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        responses: {
          ...protectedPostResponses,
          202: jsonResponse("Connection request accepted.", "InstanceResponse"),
          400: jsonResponse(
            "Invalid instance ID or idempotency key.",
            "ErrorResponse",
          ),
        },
      },
    },
    "/instances/{instanceId}/disconnect": {
      post: {
        tags: ["WhatsApp"],
        summary: "Disconnect an instance.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          { $ref: "#/components/parameters/InstanceId" },
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        responses: {
          ...protectedPostResponses,
          200: jsonResponse(
            "Instance disconnected.",
            "InstanceDisconnectedResponse",
          ),
          400: jsonResponse(
            "Invalid instance ID or idempotency key.",
            "ErrorResponse",
          ),
        },
      },
    },
    "/instances/{instanceId}": {
      delete: {
        tags: ["WhatsApp"],
        summary: "Remove an instance and disconnect its client.",
        description:
          "Session data and queued PostgreSQL broadcasts are retained. The default instance remains available to reconnect.",
        security: [{ apiKeyAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/InstanceId" }],
        responses: {
          ...protectedResponses,
          200: jsonResponse("Instance deleted.", "InstanceDeletedResponse"),
          400: jsonResponse("Invalid instance ID.", "ErrorResponse"),
          404: jsonResponse("Instance not found.", "ErrorResponse"),
        },
      },
    },
    "/instances/{instanceId}/send-message": {
      post: {
        tags: ["WhatsApp"],
        summary: "Send a message from an instance.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          { $ref: "#/components/parameters/InstanceId" },
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        requestBody: { $ref: "#/components/requestBodies/SendMessage" },
        responses: {
          ...protectedPostResponses,
          200: jsonResponse("Message sent.", "SendMessageResponse"),
          400: jsonResponse("Invalid request.", "ErrorResponse"),
          404: jsonResponse("Recipient not found.", "ErrorResponse"),
          503: { $ref: "#/components/responses/WhatsAppNotReady" },
        },
      },
    },
    "/instances/{instanceId}/reply-message": {
      post: {
        tags: ["WhatsApp"],
        summary: "Reply from an instance.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          { $ref: "#/components/parameters/InstanceId" },
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        requestBody: { $ref: "#/components/requestBodies/ReplyMessage" },
        responses: {
          ...protectedPostResponses,
          200: jsonResponse("Reply sent.", "ReplyMessageResponse"),
          400: jsonResponse("Invalid request.", "ErrorResponse"),
          404: jsonResponse("Target message not found.", "ErrorResponse"),
          503: { $ref: "#/components/responses/WhatsAppNotReady" },
        },
      },
    },
    "/instances/{instanceId}/broadcast-message": {
      post: {
        tags: ["WhatsApp"],
        summary: "Broadcast from an instance.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          { $ref: "#/components/parameters/InstanceId" },
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        requestBody: { $ref: "#/components/requestBodies/BroadcastMessage" },
        responses: {
          ...protectedPostResponses,
          202: jsonResponse(
            "Broadcast queued. Poll the broadcast status using jobId.",
            "BroadcastQueuedResponse",
          ),
          400: jsonResponse("Invalid request.", "ErrorResponse"),
        },
      },
    },
    "/instances/{instanceId}/messages": {
      post: {
        tags: ["WhatsApp"],
        summary: "Send text or rich media from an instance.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          { $ref: "#/components/parameters/InstanceId" },
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/MediaMessageRequest" },
            },
          },
        },
        responses: {
          ...protectedPostResponses,
          200: jsonResponse("Message sent.", "MediaMessageResponse"),
          400: jsonResponse(
            "Invalid request or media could not be downloaded.",
            "ErrorResponse",
          ),
          404: jsonResponse(
            "The message to reply to was not found in the chat.",
            "ErrorResponse",
          ),
          503: { $ref: "#/components/responses/WhatsAppNotReady" },
        },
      },
    },
    "/instances/{instanceId}/chats": {
      get: {
        tags: ["WhatsApp"],
        summary: "List chats.",
        security: [{ apiKeyAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/InstanceId" }],
        responses: {
          ...protectedResponses,
          200: jsonResponse("Up to 100 chats.", "ChatsResponse"),
          400: jsonResponse("Invalid instance ID.", "ErrorResponse"),
          503: { $ref: "#/components/responses/WhatsAppNotReady" },
        },
      },
    },
    "/instances/{instanceId}/chats/{chatId}/messages": {
      get: {
        tags: ["WhatsApp"],
        summary: "List recent chat messages.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          { $ref: "#/components/parameters/InstanceId" },
          {
            name: "chatId",
            in: "path",
            required: true,
            description:
              "An international phone number without a plus sign, or a WhatsApp chat ID.",
            schema: { type: "string", pattern: "^[A-Za-z0-9:_.@-]+$" },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
          },
        ],
        responses: {
          ...protectedResponses,
          200: jsonResponse("Recent chat messages.", "ChatMessagesResponse"),
          400: jsonResponse("Invalid instance or chat ID.", "ErrorResponse"),
          404: jsonResponse("Chat not found.", "ErrorResponse"),
          503: { $ref: "#/components/responses/WhatsAppNotReady" },
        },
      },
    },
    "/instances/{instanceId}/media/{mediaId}": {
      get: {
        tags: ["WhatsApp"],
        summary: "Download received local media.",
        security: [{ apiKeyAuth: [] }],
        parameters: [
          { $ref: "#/components/parameters/InstanceId" },
          {
            name: "mediaId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          ...protectedResponses,
          200: {
            description: "Media file.",
            content: { "application/octet-stream": {} },
            headers: { "Content-Disposition": { schema: { type: "string" } } },
          },
          400: jsonResponse("Invalid instance ID.", "ErrorResponse"),
          404: jsonResponse("Media not found.", "ErrorResponse"),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      apiKeyAuth: {
        type: "apiKey",
        in: "header",
        name: "x-api-key",
      },
    },
    parameters: {
      IdempotencyKey: {
        name: "Idempotency-Key",
        in: "header",
        required: false,
        schema: { type: "string", maxLength: 128 },
      },
      InstanceId: {
        name: "instanceId",
        in: "path",
        required: true,
        schema: { $ref: "#/components/schemas/InstanceId" },
      },
    },
    responses: {
      Unauthorized: jsonResponse(
        "Missing or invalid API key.",
        "ErrorResponse",
      ),
      RateLimited: {
        ...jsonResponse("Rate limit exceeded.", "ErrorResponse"),
        headers: {
          "Retry-After": {
            description: "Seconds until the rate limit resets.",
            required: true,
            schema: { type: "integer", minimum: 1 },
          },
        },
      },
      BodyTooLarge: jsonResponse(
        "Request body exceeds 256 KiB.",
        "ErrorResponse",
      ),
      IdempotencyConflict: jsonResponse(
        "The key was used for a different request, or the original request is pending or has an unknown outcome.",
        "ErrorResponse",
      ),
      WhatsAppNotReady: {
        ...jsonResponse(
          "WhatsApp is offline. Retry once the instance is ready. Reuse the idempotency key if one was provided.",
          "ErrorResponse",
        ),
        headers: {
          "Retry-After": {
            description: "Seconds to wait before retrying.",
            required: true,
            schema: { type: "integer", example: 5 },
          },
        },
      },
    },
    requestBodies: {
      SendMessage: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/SendMessageRequest" },
          },
        },
      },
      ReplyMessage: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ReplyMessageRequest" },
          },
        },
      },
      BroadcastMessage: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/BroadcastMessageRequest" },
          },
        },
      },
    },
    schemas: {
      ErrorResponse: {
        type: "object",
        required: ["message"],
        properties: { message: { type: "string" } },
      },
      HealthResponse: {
        type: "object",
        required: ["status", "service", "timestamp"],
        properties: {
          status: { type: "string", example: "ok" },
          service: { type: "string", example: "whatsapp-n8n-server" },
          timestamp: { type: "string", format: "date-time" },
        },
      },
      QrCodeResponse: {
        type: "object",
        required: ["message", "status"],
        properties: {
          message: { type: "string" },
          status: { $ref: "#/components/schemas/ConnectionStatus" },
          qrCode: {
            type: "string",
            description:
              "QR payload. Present only while available and expires after one minute.",
          },
        },
      },
      WhatsappStatusResponse: {
        type: "object",
        required: ["status", "service", "timestamp"],
        properties: {
          status: { $ref: "#/components/schemas/ConnectionStatus" },
          service: { type: "string", const: "whatsapp" },
          timestamp: { type: "string", format: "date-time" },
        },
      },
      ConnectionStatus: {
        type: "string",
        enum: ["initializing", "qr", "authenticating", "ready", "disconnected"],
      },
      SendMessageRequest: {
        type: "object",
        required: ["chatId", "message"],
        properties: {
          chatId: { type: "string", example: "51123456789" },
          message: { type: "string", minLength: 1 },
        },
      },
      SendMessageResponse: {
        type: "object",
        required: ["status", "message", "data"],
        properties: {
          status: { type: "string", example: "OK" },
          message: { type: "string", example: "Message sent successfully" },
          data: {
            type: "object",
            required: ["chatId", "message"],
            properties: {
              chatId: { type: "string" },
              message: { type: "string" },
            },
          },
        },
      },
      MediaMessageRequest: {
        type: "object",
        required: ["type", "chatId"],
        oneOf: [
          {
            properties: { type: { const: "text" }, body: { minLength: 1 } },
            required: ["body"],
          },
          {
            properties: { type: { not: { const: "text" } } },
            required: ["mediaUrl"],
          },
        ],
        properties: {
          type: {
            type: "string",
            enum: ["text", "image", "audio", "video", "document"],
          },
          chatId: {
            type: "string",
            minLength: 1,
            maxLength: 100,
            pattern: "^[A-Za-z0-9:_.@-]+$",
            description: "An international phone number or a WhatsApp chat ID.",
          },
          body: {
            type: "string",
            description: "Text body, or fallback media caption.",
          },
          caption: { type: "string" },
          mediaUrl: {
            type: "string",
            format: "uri",
            description: "Direct public HTTP(S) URL that resolves to IPv4.",
          },
          filename: { type: "string", maxLength: 255 },
          replyToMessageId: { type: "string", minLength: 1 },
        },
      },
      MediaMessageResponse: {
        type: "object",
        required: ["status", "message", "providerMessageId"],
        properties: {
          status: { type: "string", const: "OK" },
          message: { type: "string", example: "Message sent successfully" },
          providerMessageId: {
            type: "string",
            description:
              "WhatsApp message ID for correlating acknowledgement events.",
          },
        },
      },
      ReplyMessageRequest: {
        type: "object",
        required: ["chatId", "messageId", "message"],
        properties: {
          chatId: { type: "string", example: "51123456789" },
          messageId: { type: "string", example: "MESSAGE_ID" },
          message: { type: "string", minLength: 1 },
        },
      },
      ReplyMessageResponse: {
        type: "object",
        required: ["status", "message", "data"],
        properties: {
          status: { type: "string", example: "OK" },
          message: { type: "string", example: "Message replied successfully" },
          data: {
            type: "object",
            required: ["chatId", "messageId", "message"],
            properties: {
              chatId: { type: "string" },
              messageId: { type: "string" },
              message: { type: "string" },
            },
          },
        },
      },
      BroadcastMessageRequest: {
        type: "object",
        required: ["chatIds", "message"],
        properties: {
          chatIds: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: { type: "string", example: "51123456789" },
          },
          message: { type: "string", minLength: 1 },
        },
      },
      InstanceId: {
        type: "string",
        pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$",
        example: "sales",
      },
      InstanceRequest: {
        type: "object",
        required: ["instanceId"],
        properties: {
          instanceId: { $ref: "#/components/schemas/InstanceId" },
        },
      },
      InstancesResponse: {
        type: "object",
        required: ["instances"],
        properties: {
          instances: {
            type: "array",
            items: { $ref: "#/components/schemas/InstanceId" },
            example: ["default", "sales"],
          },
        },
      },
      InstanceResponse: {
        type: "object",
        required: ["instanceId", "status"],
        properties: {
          instanceId: { $ref: "#/components/schemas/InstanceId" },
          status: { $ref: "#/components/schemas/ConnectionStatus" },
        },
      },
      InstanceDisconnectedResponse: {
        type: "object",
        required: ["instanceId", "status"],
        properties: {
          instanceId: { $ref: "#/components/schemas/InstanceId" },
          status: { type: "string", const: "disconnected" },
        },
      },
      InstanceDeletedResponse: {
        type: "object",
        required: ["instanceId", "status"],
        properties: {
          instanceId: { $ref: "#/components/schemas/InstanceId" },
          status: { type: "string", const: "deleted" },
        },
      },
      ChatsResponse: {
        type: "array",
        maxItems: 100,
        items: {
          type: "object",
          required: ["id", "unreadCount", "timestamp"],
          properties: {
            id: { type: "string", example: "51123456789@c.us" },
            name: { type: "string" },
            unreadCount: { type: "integer" },
            timestamp: {
              type: "integer",
              description: "Last activity as Unix seconds.",
            },
          },
        },
      },
      ChatMessagesResponse: {
        type: "array",
        maxItems: 100,
        items: {
          type: "object",
          required: [
            "providerMessageId",
            "messageId",
            "from",
            "to",
            "body",
            "type",
            "timestamp",
          ],
          properties: {
            providerMessageId: { type: "string" },
            messageId: {
              type: "string",
              description: "Alias for providerMessageId.",
            },
            from: { type: "string" },
            to: { type: "string" },
            body: { type: "string" },
            type: {
              type: "string",
              description: "Original WhatsApp Web message type.",
              example: "chat",
            },
            timestamp: {
              type: "integer",
              description: "Message creation time as Unix seconds.",
            },
          },
        },
      },
      BroadcastQueuedResponse: {
        type: "object",
        required: ["status", "jobId"],
        properties: {
          status: { type: "string", enum: ["queued"] },
          jobId: { type: "string", format: "uuid" },
        },
      },
      BroadcastJobResponse: {
        type: "object",
        required: ["id", "status", "createdAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          status: {
            type: "string",
            enum: ["queued", "processing", "completed", "partial", "failed"],
          },
          createdAt: { type: "string", format: "date-time" },
          completedAt: { type: "string", format: "date-time" },
          result: {
            type: "object",
            required: ["sent", "failed"],
            properties: {
              sent: { type: "integer", minimum: 0 },
              failed: {
                type: "array",
                items: {
                  type: "object",
                  required: ["chatId", "reason"],
                  properties: {
                    chatId: { type: "string" },
                    reason: { type: "string" },
                  },
                },
              },
            },
          },
          error: { type: "string" },
        },
      },
    },
  },
} as const;

export const renderScalarHtml = () => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>WhatsApp n8n Server API</title>
    <style>
      :root {
        color-scheme: dark;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #0b1020;
      }

      html,
      body {
        height: 100%;
        margin: 0;
      }

      body {
        background:
          radial-gradient(circle at top, rgba(56, 189, 248, 0.18), transparent 35%),
          linear-gradient(180deg, #0b1020 0%, #111827 100%);
      }

      #app {
        min-height: 100vh;
      }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script src="${scalarUrl}" integrity="${scalarIntegrity}" crossorigin="anonymous"></script>
    <script>
      if (!window.Scalar?.createApiReference) {
        document.getElementById('app').innerHTML = '<p style="color:white;padding:24px;font-family:monospace">Scalar failed to load.</p>';
      } else {
        window.Scalar.createApiReference('#app', {
          url: '${specUrl}',
        });
      }
    </script>
  </body>
</html>`;
