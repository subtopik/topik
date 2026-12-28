import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { TopikAccordion, TopikTab, TopikTabs } from "../theme/components";

const meta = {
  title: "Content React/Tabs",
  component: TopikTabs,
  render: () => (
    <TopikTabs>
      <TopikTab title="Write">Write your content in Topik Markdown.</TopikTab>
      <TopikTab title="Preview">Preview it in your application.</TopikTab>
      <TopikTab title="Publish">Publish when you are ready.</TopikTab>
    </TopikTabs>
  ),
} satisfies Meta<typeof TopikTabs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const SecondPanel: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "Preview" }));
    await expect(canvas.getByRole("tabpanel")).toHaveTextContent("Preview it in your application.");
  },
};
export const KeyboardNavigation: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "Write" }));
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("tab", { name: "Preview" })).toHaveFocus();
    await expect(canvas.getByRole("tab", { name: "Preview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.keyboard("{End}");
    await expect(canvas.getByRole("tab", { name: "Publish" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("tab", { name: "Write" })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect(canvas.getByRole("tab", { name: "Publish" })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    await expect(canvas.getByRole("tabpanel")).toHaveTextContent(
      "Write your content in Topik Markdown.",
    );
  },
};
export const RepeatedFragmentLink: Story = {
  render: () => (
    <>
      {/* Storybook sets <base target="_parent">, which would take the link out of the canvas. */}
      <a href="#repeated-target" target="_self">
        Go to the target
      </a>
      <div style={{ height: "200vh" }} />
      <TopikTabs>
        <TopikTab title="First">First panel.</TopikTab>
        <TopikTab title="Second">
          <TopikAccordion title="More">
            <h2 id="repeated-target">Repeated target</h2>
          </TopikAccordion>
        </TopikTab>
      </TopikTabs>
      <div style={{ height: "200vh" }} />
    </>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const view = canvasElement.ownerDocument.defaultView!;
    const link = canvas.getByRole("link", { name: "Go to the target" });
    const expectTarget = () =>
      waitFor(async () => {
        const target = canvas.getByRole("heading", { name: "Repeated target" });
        await expect(target).toBeVisible();
        await expect(Math.abs(target.getBoundingClientRect().top)).toBeLessThan(100);
      });
    try {
      await userEvent.click(link);
      await expectTarget();
      await userEvent.click(canvas.getByText("More"));
      await userEvent.click(canvas.getByRole("tab", { name: "First" }));
      view.scrollTo(0, 0);
      await userEvent.click(link);
      await expectTarget();
    } finally {
      view.history.replaceState(null, "", view.location.pathname + view.location.search);
    }
  },
};
