// Copyright 2023 Vercel, Inc. Licensed under Apache 2.0: https://www.apache.org/licenses/LICENSE-2.0
// Adapted from Vercel AI Elements (Apache-2.0), https://elements.ai-sdk.dev/api/registry/conversation.json
// Local controls and unlayered layout; omit the download/empty-state controls.
import { Button } from '../ui/controls';
import { twMerge as cn } from 'tailwind-merge';
import { ArrowDownIcon } from 'lucide-react';
import type { ComponentProps } from "react";
import { useCallback } from "react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";

export type ConversationProps = ComponentProps<typeof StickToBottom>;

export const Conversation = ({ className, ...props }: ConversationProps) => (
  <StickToBottom
    className={cn("relative flex-1 overflow-y-hidden", className)}
    style={{position:"relative",flex:1,minHeight:0,overflow:"hidden"}}
    initial="instant"
    resize="smooth"
    role="log"
    {...props}
  />
);

export type ConversationContentProps = ComponentProps<
  typeof StickToBottom.Content
>;

export const ConversationContent = ({
  className,
  ...props
}: ConversationContentProps) => (
  <StickToBottom.Content
    className={cn("flex flex-col gap-8 p-4", className)}
    {...props}
  />
);

export type ConversationScrollButtonProps = ComponentProps<typeof Button>;

export const ConversationScrollButton = ({
  className,
  ...props
}: ConversationScrollButtonProps) => {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  const handleScrollToBottom = useCallback(() => {
    scrollToBottom();
  }, [scrollToBottom]);

  return (
    !isAtBottom && (
      <Button
        className={cn(
          "absolute bottom-4 left-[50%] translate-x-[-50%] rounded-full dark:bg-background dark:hover:bg-muted",
          className
        )}
        onClick={handleScrollToBottom}
        style={{position:"absolute",bottom:12,left:"50%",transform:"translateX(-50%)",borderRadius:"50%",zIndex:2}}
        size="icon"
        type="button"
        aria-label="返回最新消息"
        {...props}
      >
        <ArrowDownIcon className="size-4" />
      </Button>
    )
  );
};
