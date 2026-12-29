Fixed: Previews of an Alchemy Worker with a fixed name update after each push

Before, only the first push of a change got a preview. A preview from before this version can still
fail to update; a new change gets one that does. Projects that use Durable Objects or keep Alchemy's
state in Cloudflare still get no preview.
