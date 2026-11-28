/* eslint-env jest */
// KTD4：isMultiUserMode 的默认读取保持上游语义（出错当成 false），
// failClosed 读取在数据库出错时抛出，供鉴权路径拒绝请求。
jest.mock("../../utils/prisma", () => ({
  system_settings: { findFirst: jest.fn() },
}));

const prisma = require("../../utils/prisma");
const { SystemSettings } = require("../../models/systemSettings");

let consoleError;
beforeEach(() => {
  jest.clearAllMocks();
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

describe("SystemSettings.isMultiUserMode", () => {
  it("reads the multi_user_mode flag", async () => {
    prisma.system_settings.findFirst.mockResolvedValue({ value: "true" });
    await expect(SystemSettings.isMultiUserMode()).resolves.toBe(true);
    await expect(
      SystemSettings.isMultiUserMode({ failClosed: true })
    ).resolves.toBe(true);
    expect(prisma.system_settings.findFirst).toHaveBeenLastCalledWith({
      where: { label: "multi_user_mode" },
    });
  });

  it("treats a missing setting as single-user mode in both reads", async () => {
    prisma.system_settings.findFirst.mockResolvedValue(null);
    await expect(SystemSettings.isMultiUserMode()).resolves.toBe(false);
    await expect(
      SystemSettings.isMultiUserMode({ failClosed: true })
    ).resolves.toBe(false);
  });

  it("default read still swallows database errors (upstream behaviour)", async () => {
    prisma.system_settings.findFirst.mockRejectedValue(
      new Error("database is locked")
    );
    await expect(SystemSettings.isMultiUserMode()).resolves.toBe(false);
  });

  it("fail-closed read surfaces database errors", async () => {
    prisma.system_settings.findFirst.mockRejectedValue(
      new Error("database is locked")
    );
    await expect(
      SystemSettings.isMultiUserMode({ failClosed: true })
    ).rejects.toThrow("database is locked");
  });
});
