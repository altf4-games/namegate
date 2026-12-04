import { TopicId, TopicMessageSubmitTransaction, type Client } from "@hashgraph/sdk";
import type { LogSink } from "./decisionLog.js";

/**
 * An HCS sink that returns only after the LAST chunk of the message has reached consensus, so that "published" really means
 * ordered before anything the agent does next. (`execute` alone returns after the first chunk's response.) The sequence
 * returned is that of the first chunk.
 */
export function agentSink(client: Client, topicId: string): LogSink {
  return {
    async submit(message) {
      const responses = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topicId)).setMessage(message).executeAll(client);
      const first = await responses[0].getReceipt(client);
      await responses[responses.length - 1].getReceipt(client);
      return { sequence: first.topicSequenceNumber?.toString() ?? "?" };
    },
  };
}
