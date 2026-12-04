import { z } from "zod";

const phoneNumberSchema = z
  .string()
  .trim()
  .min(1, "chatId is required")
  .regex(/^\+?[1-9]\d{1,14}$/, "chatId must be a valid phone number");

const messageSchema = z.string().trim().min(1, "message is required");

export const sendMessageSchema = z.object({
  chatId: phoneNumberSchema,
  message: messageSchema,
});

export const replyMessageSchema = z.object({
  chatId: phoneNumberSchema,
  messageId: z.string().trim().min(1, "messageId is required"),
  message: messageSchema,
});

export const broadcastMessageSchema = z.object({
  chatIds: z
    .array(phoneNumberSchema)
    .min(1, "chatIds must contain at least one recipient")
    .max(100, "chatIds cannot contain more than 100 recipients"),
  message: messageSchema,
});

export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type ReplyMessageInput = z.infer<typeof replyMessageSchema>;
export type BroadcastMessageInput = z.infer<typeof broadcastMessageSchema>;

const chatIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9:_\-.@]+$/);
export const mediaMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    chatId: chatIdSchema,
    body: messageSchema,
    replyToMessageId: z.string().trim().min(1).optional(),
  }),
  z.object({
    type: z.enum(["image", "audio", "video", "document"]),
    chatId: chatIdSchema,
    mediaUrl: z.string().url(),
    body: z.string().trim().optional(),
    caption: z.string().trim().optional(),
    filename: z.string().trim().max(255).optional(),
    replyToMessageId: z.string().trim().min(1).optional(),
  }),
]);
export type MediaMessageInput = z.infer<typeof mediaMessageSchema>;
