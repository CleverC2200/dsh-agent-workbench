import type { Context } from '@deepseek-ai/cordis';
import type {
  UserTextNodeProps,
  UserTextRule,
} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import { nextPageReference } from './reference.ts';

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    'workbench-page': { readonly label: string };
  }
}

const pageRule: UserTextRule<'workbench-page'> = {
  id: 'workbench-page',
  order: 10,
  match(text, from) {
    const reference = nextPageReference(text, from);
    if (!reference) return;
    const { start, end, label } = reference;
    return { id: 'workbench-page', start, end, data: { label } };
  },
};

export function mountReferenceMessages(ctx: Context): void {
  ctx.uiConversation.userText.register(pageRule);
  ctx.slots.inject('conversation.user.text.node', () =>
    ctx.slots.register(
      { name: 'conversation.user.text.node', key: 'workbench-page', priority: 100 },
      ReferenceMessage,
    ),
  );
}

export function ReferenceMessage({ node }: UserTextNodeProps<'workbench-page'>) {
  return <span data-page-reference-label>{node.data.label}</span>;
}
