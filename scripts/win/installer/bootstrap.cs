using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Windows.Forms;

// A native .NET Framework executable. The Inno payload is appended at build time.
internal static class Bootstrap
{
    private static long PayloadEnd(FileStream file)
    {
        // Authenticode appends a certificate table and may align it to 8 bytes.
        var reader = new BinaryReader(file);
        file.Position = 0x3c;
        int pe = reader.ReadInt32();
        file.Position = pe + 24;
        int kind = reader.ReadUInt16();
        int directories = pe + 24 + (kind == 0x20b ? 112 : 96);
        file.Position = directories + 4 * 8;
        uint certificate = reader.ReadUInt32();
        long end = certificate == 0 ? file.Length : certificate;
        for (int pad = 0; pad < 8; pad++)
        {
            long candidate = end - pad;
            if (candidate < 48) break;
            file.Position = candidate - 8;
            if (Encoding.ASCII.GetString(reader.ReadBytes(8)) == "VHBIN001") return candidate;
        }
        throw new InvalidDataException("Installer payload marker missing.");
    }

    private static string Quote(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { result.Append('\\', slashes * 2 + 1); result.Append(c); }
            else { result.Append('\\', slashes); result.Append(c); }
            slashes = 0;
        }
        result.Append('\\', slashes * 2);
        return result.Append('"').ToString();
    }

    private static string CreatePrivateDirectory(bool silent)
    {
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(true, false);
        var user = WindowsIdentity.GetCurrent().User;
        foreach (IdentityReference identity in new IdentityReference[] {
            user, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
            new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null) })
        {
            security.AddAccessRule(new FileSystemAccessRule(identity, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None, AccessControlType.Allow));
        }
        string beside = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        string configured = Environment.GetEnvironmentVariable("VIBEHARNESS_INSTALLER_TEMP_DIR");
        string baseDir = !String.IsNullOrWhiteSpace(configured) ? configured : beside;
        string systemRoot = Path.GetPathRoot(Environment.SystemDirectory);
        bool onSystemDrive = String.Equals(Path.GetPathRoot(baseDir), systemRoot, StringComparison.OrdinalIgnoreCase);
        if (String.IsNullOrWhiteSpace(configured) && onSystemDrive)
        {
            if (silent) throw new IOException("Set VIBEHARNESS_INSTALLER_TEMP_DIR to a writable folder with sufficient space.");
            baseDir = ChooseTemporaryFolder(beside);
        }
        Exception last = null;
        for (int attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                if (String.IsNullOrEmpty(baseDir) || !Directory.Exists(baseDir)) throw new DirectoryNotFoundException(baseDir);
                string path = Path.Combine(baseDir, ".VibeHarness-Installer-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(path, security);
                // Verify actual write access, including for restricted user tokens.
                string probe = Path.Combine(path, "write-test");
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                return path;
            }
            catch (Exception error) { last = error; }
            if (silent || attempt != 0) break;
            baseDir = ChooseTemporaryFolder(beside);
        }
        throw new IOException("No writable private installation temporary directory was found.", last);
    }

    private static string ChooseTemporaryFolder(string initial)
    {
        using (var dialog = new FolderBrowserDialog())
        {
            dialog.Description = "Choose a folder with free space for temporary VibeHarness installation files.";
            dialog.SelectedPath = initial;
            if (dialog.ShowDialog() != DialogResult.OK) throw new OperationCanceledException("Installation cancelled.");
            return dialog.SelectedPath;
        }
    }

    private static string CreateLogFile(string directory)
    {
        string parent = Path.GetDirectoryName(directory);
        string path = Path.Combine(parent, "VibeHarness-Setup-" +
            DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N") + ".log");
        using (File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) { }
        return path;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        string directory = null;
        try
        {
            bool silent = Array.Exists(args, delegate(string arg) {
                return arg.Equals("/VERYSILENT", StringComparison.OrdinalIgnoreCase) || arg.Equals("/SILENT", StringComparison.OrdinalIgnoreCase);
            });
            directory = CreatePrivateDirectory(silent);
            string setup = Path.Combine(directory, "VibeHarness-Setup.exe");
            using (var input = File.OpenRead(Assembly.GetExecutingAssembly().Location))
            {
                long end = PayloadEnd(input);
                var reader = new BinaryReader(input);
                input.Position = end - 48;
                byte[] expected = reader.ReadBytes(32);
                long length = reader.ReadInt64();
                if (length <= 0 || length > end - 48) throw new InvalidDataException("Invalid payload size.");
                input.Position = end - 48 - length;
                using (var output = File.Create(setup))
                using (var hash = SHA256.Create())
                {
                    byte[] buffer = new byte[1024 * 1024];
                    long remaining = length;
                    while (remaining > 0)
                    {
                        int count = input.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
                        if (count == 0) throw new EndOfStreamException();
                        output.Write(buffer, 0, count);
                        hash.TransformBlock(buffer, 0, count, buffer, 0);
                        remaining -= count;
                    }
                    hash.TransformFinalBlock(new byte[0], 0, 0);
                    if (!String.Equals(Convert.ToBase64String(hash.Hash), Convert.ToBase64String(expected), StringComparison.Ordinal))
                        throw new InvalidDataException("Installer integrity check failed.");
                }
            }
            var start = new ProcessStartInfo(setup);
            start.UseShellExecute = false;
            var arguments = new List<string>(args);
            string logPath = null;
            bool hasLog = arguments.Exists(delegate(string arg) {
                return arg.Equals("/LOG", StringComparison.OrdinalIgnoreCase) ||
                    arg.StartsWith("/LOG=", StringComparison.OrdinalIgnoreCase);
            });
            if (!hasLog)
            {
                try {
                    logPath = CreateLogFile(directory);
                    arguments.Add("/LOG=" + logPath);
                } catch { }
            }
            start.Arguments = String.Join(" ", arguments.ConvertAll(Quote).ToArray());
            start.EnvironmentVariables["TEMP"] = directory;
            start.EnvironmentVariables["TMP"] = directory;
            string sourceDirectory = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string systemDrive = Path.GetPathRoot(Environment.SystemDirectory);
            if (String.Equals(Path.GetPathRoot(sourceDirectory), systemDrive, StringComparison.OrdinalIgnoreCase))
                sourceDirectory = Path.GetDirectoryName(directory);
            if (!String.Equals(Path.GetPathRoot(sourceDirectory), systemDrive, StringComparison.OrdinalIgnoreCase))
                start.EnvironmentVariables["VIBEHARNESS_INSTALLER_SOURCE_DIR"] = sourceDirectory;
            using (var child = Process.Start(start))
            {
                child.WaitForExit();
                int code = child.ExitCode;
                if (code != 0 && code != 2 && logPath != null &&
                    Array.IndexOf(args, "/VERYSILENT") < 0 && Array.IndexOf(args, "/SILENT") < 0)
                    MessageBox.Show("Setup did not finish. The installation log is available at:\n" + logPath,
                        "VibeHarness Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return code;
            }
        }
        catch (OperationCanceledException) { return 2; }
        catch (Exception error)
        {
            string diagnostic = Environment.GetEnvironmentVariable("VIBEHARNESS_BOOTSTRAP_LOG");
            if (!String.IsNullOrEmpty(diagnostic)) { try { File.WriteAllText(diagnostic, error.ToString()); } catch { } }
            if (Array.IndexOf(args, "/VERYSILENT") < 0)
                MessageBox.Show("VibeHarness could not start the installer.\n" + error.Message,
                    "VibeHarness Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        finally
        {
            if (directory != null) { try { Directory.Delete(directory, true); } catch { } }
        }
    }
}
